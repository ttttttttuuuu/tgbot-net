# Telegram Bot 订阅分发系统架构

## 1. 高水平架构图

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│                              外部数据源层                                        │
├────────────────────┬─────────────────────┬─────────────────────────────────────┤
│   PostgreSQL       │   HTTP API          │   RSS Feeds                         │
│   (轮询拉取)       │   (Webhook/定时)    │   (定时拉取)                        │
└─────────┬──────────┴──────────┬──────────┴──────────┬────────────────────────┘
          │                     │                      │
          │    ┌────────────────┴─────────────────────┐ │
          │    │         Message Aggregator          │ │
          │    │   (统一消息组装 + 标准化格式)        │ │
          │    └────────────────┬────────────────────┘ │
          │                     │                      │
          └─────────────────────┼──────────────────────┘
                                │
                                ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│                           NATS JetStream Layer                                  │
│  ┌─────────────────────────────┐    ┌─────────────────────────────────────────┐ │
│  │    subscription-events     │    │        distribution-acks               │ │
│  │    (Main Stream)           │    │        (Feedback Stream)                │ │
│  │  - retention: 7d           │    │  - retention: 3d                        │ │
│  │  - replicas: 1              │    │  - 状态反馈给后端                       │ │
│  │  - durable consumers       │    └─────────────────────────────────────────┘ │
│  └─────────────────────────────┘                                               │
│                                                                                 │
│  ┌─────────────────────────────┐    ┌─────────────────────────────────────────┐ │
│  │    DLQ (Dead Letter)        │    │        keyword-updates                │ │
│  │    (失败消息持久化)         │    │        (关键字热更新)                    │ │
│  └─────────────────────────────┘    └─────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────────────────────┘
                                │                                 ▲
                                ▼                                 │
┌─────────────────────────────────────────────────────────────────────────────────┐
│                              Bot Worker Layer                                   │
│  ┌──────────────────────────────────────────────────────────────────────────┐  │
│  │                         Distribution Worker                              │  │
│  │  ┌─────────────┐  ┌──────────────┐  ┌─────────────┐  ┌───────────────┐  │  │
│  │  │  Message    │  │  Ratelimit   │  │   Telegram │  │   Status      │  │  │
│  │  │  Parser     │─▶│  Middleware  │─▶│   Sender   │─▶│   Feedback    │  │  │
│  │  │             │  │  (Redis)     │  │            │  │   Publisher   │  │  │
│  │  └─────────────┘  └──────────────┘  └─────────────┘  └───────────────┘  │  │
│  └──────────────────────────────────────────────────────────────────────────┘  │
│                                                                                 │
│  ┌──────────────────────────────────────────────────────────────────────────┐  │
│  │                      Interactive Handler                                 │  │
│  │  ┌─────────────┐  ┌──────────────┐  ┌─────────────┐  ┌───────────────┐  │  │
│  │  │  Command   │  │  Keyword     │  │  Join       │  │   Session     │  │  │
│  │  │  Responder │  │  Matcher     │  │  Request    │  │   Manager     │  │  │
│  │  │             │  │  (Hot Reload)│  │  Handler    │  │   (Redis)     │  │  │
│  │  └─────────────┘  └──────────────┘  └─────────────┘  └───────────────┘  │  │
│  └──────────────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────────────┘
                                │
                                ▼
┌─────────────────────────────────────────────────────────────────────────────────┐
│                              外部服务层                                         │
├─────────────────────────┬─────────────────────┬─────────────────────────────────┤
│   Telegram Bot API      │   Redis Cache       │   Backend HTTP Callback         │
│   (消息发送/接收)       │   (限流/缓存/状态)   │   (状态回传)                    │
└─────────────────────────┴─────────────────────┴─────────────────────────────────┘
```

## 2. 组件拆解

| 组件 | 职责 | 技术栈 | 关键库 |
|------|------|--------|--------|
| **Message Aggregator** | 从多数据源拉取消息，统一标准化后推送到 JetStream | Node.js | `nats`, `pg`, `node-cron` |
| **NATS JetStream** | 消息持久化、可靠投递、死信处理 | NATS Server | `jetstream` |
| **Distribution Worker** | 从 JetStream 消费消息，分发到 TG 群/私聊 | Node.js | `telegraf`, `nats`, `ioredis` |
| **Ratelimit Middleware** | 用户限流（token bucket），防止滥用 | Node.js | `ioredis`, `lua script` |
| **Keyword Matcher** | 关键字自动回复，热更新支持 | Node.js | `ioredis` |
| **Command Handler** | /命令响应 (/start, /help, /status 等) | Node.js | `telegraf` |
| **Join Request Handler** | 自动审批入群请求 | Node.js | `telegraf` |
| **Status Feedback Publisher** | 发送状态反馈到后端 | Node.js | `nats`, `axios` |
| **Config Manager** | 配置驱动，支持热更新 | Node.js | `dotenv`, `chokidar` |
| **Logger** | 结构化日志 + Trace ID | Node.js | `pino` |

## 3. 数据流与示例

### 3.1 主消息流程

```
┌─────────────┐     ┌─────────────┐     ┌─────────────┐     ┌─────────────┐
│   Source    │────▶│ Aggregator  │────▶│  JetStream  │────▶│   Worker    │
│  (PG/API)   │     │             │     │  (Stream)   │     │  (Consumer) │
└─────────────┘     └─────────────┘     └─────────────┘     └─────────────┘
                                                                      │
                                                                      ▼
                                                               ┌─────────────┐
                                                               │   Telegram  │
                                                               │     API     │
                                                               └─────────────┘
```

### 3.2 消息格式

**订阅事件 (subscription-events):**
```json
{
  "event_id": "550e8400-e29b-41d4-a716-446655440000",
  "subscription_id": "sub-12345",
  "source": "rss",
  "created_at": "2026-03-15T10:00:00Z",
  "content": {
    "title": "最新技术文章",
    "link": "https://example.com/article/123",
    "description": "这是一篇关于...",
    "image": "https://example.com/img.jpg"
  },
  "targets": {
    "telegram": ["-1001234567890", "987654321"]
  }
}
```

**状态反馈 (distribution-acks):**
```json
{
  "event_id": "550e8400-e29b-41d4-a716-446655440000",
  "status": "partial",
  "details": [
    {"chat_id": "-1001234567890", "success": true},
    {"chat_id": "987654321", "success": false, "error": "chat not found"}
  ],
  "completed_at": "2026-03-15T10:00:05Z"
}
```

### 3.3 完整流程步骤

1. **数据源拉取**: 从 PostgreSQL 轮询、API Webhook 或 RSS 获取新消息
2. **消息标准化**: Aggregator 统一消息格式
3. **推送到 JetStream**: 生产者将消息发布到 `subscription-events` Stream
4. **消费消息**: Worker 使用 durable consumer 拉取消息
5. **限流检查**: Redis 检查用户配额（token bucket）
6. **发送消息**: Telegraf 发送到 Telegram API
7. **状态反馈**: 收集发送结果，发布到 `distribution-acks` Stream
8. **后端回调**: 通过 HTTP POST 回调通知后端发送结果

## 4. 关键实现代码

详细代码见 `src/` 目录。

### 4.1 目录结构

```
src/
├── config/
│   └── index.js          # 配置管理
├── services/
│   ├── nats.js           # NATS JetStream 服务
│   ├── redis.js          # Redis 缓存服务
│   ├── telegram.js       # Telegram Bot 服务
│   ├── producer.js       # 消息生产者
│   └── consumer.js       # 消息消费者
├── middleware/
│   ├── ratelimit.js      # 限流中间件
│   └── keyword.js        # 关键字热更新
├── handlers/
│   ├── command.js        # 命令处理器
│   └── keyboard.js        # 关键字匹配
├── utils/
│   ├── logger.js         # 日志工具
│   └── retry.js          # 重试逻辑
└── index.js              # 入口文件
```

## 5. 错误处理与恢复

### 5.1 重试策略 (指数退避)

- 最大重试次数: 3
- 初始间隔: 1s
- 最大间隔: 30s
- 退避倍数: 2

### 5.2 死信处理

- 失败消息超过重试次数后进入 DLQ
- DLQ 消息保留 7 天供人工处理
- 支持消息重新投递

### 5.3 崩溃恢复

- Docker/K8s: `restart: always` 策略
- JetStream: durable consumer 自动恢复
- Redis: 持久化 key + 定期快照

## 6. Trade-offs

| 方面 | NATS JetStream | Kafka | Redis Streams |
|------|---------------|-------|---------------|
| **部署复杂度** | 低 (单节点) | 高 (集群) | 中 |
| **性能** | 高 | 高 | 中 |
| **功能 (持久化/消费组)** | 完善 | 完善 | 基础 |
| **成本** | 低 | 中 | 低 |
| **生态** | Golang 为主 | 成熟 | 成熟 |
| **选择理由** | 轻量、易运维、功能足够 | 功能最全但重 | 功能偏弱 |

**选择 NATS JetStream 的原因:**
1. 单节点即可满足需求，降低运维成本
2. 内置持久化、消费者组、Exactly-Once 语义
3. 轻量级，资源占用低
4. 与 Node.js 生态集成良好 (`nats.js`)

## 7. 未来扩展

### 7.1 RSS 订阅器
- 新增独立 Consumer 从 RSS 源拉取
- 统一格式后推送到 JetStream
- 支持多源并行拉取

### 7.2 多平台支持
- 扩展 `targets` 字段支持 Discord、Slack 等
- 新增对应 Sender 实现

### 7.3 消息模板
- 支持自定义消息模板
- 模板热更新

### 7.4 统计分析
- 发送成功率统计
- 用户活跃度分析

## 8. 配置驱动与热更新

```javascript
// config.yaml 示例
bot:
  token: "${TG_BOT_TOKEN}"
  admin_ids: [123456789]

nats:
  servers: ["nats://localhost:4222"]
  stream: "subscription-events"

redis:
  host: "localhost"
  port: 6379

ratelimit:
  default_limit: 10
  window_seconds: 60

keywords:
  refresh_interval: 300000  // 5分钟
```

热更新: 使用 `chokidar` 监听配置文件变化，动态重新加载。

## 9. 日志结构

```json
{
  "level": "info",
  "time": "2026-03-15T10:00:00.000Z",
  "trace_id": "550e8400-e29b-41d4-a716-446655440000",
  "msg": "Message sent successfully",
  "context": {
    "chat_id": "-1001234567890",
    "event_id": "..."
  }
}
```

---

**版本**: 1.0.0  
**最后更新**: 2026-03-15