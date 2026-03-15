# Telegram Bot 系統執行教學

## 前置需求

- Node.js 18+
- Docker & Docker Compose
- NATS Server
- Redis
- PostgreSQL (可選)

## 快速啟動 (Docker)

### 1. 環境配置

```bash
# 複製環境變數模板
cp .env.example .env
```

編輯 `.env` 文件，填入以下必要資訊：

```env
# Telegram Bot Token (從 @BotFather 獲取)
TG_BOT_TOKEN=your_bot_token_here

# NATS 認證
NATS_USER=admin
NATS_PASS=password

# Redis 密碼
REDIS_PASSWORD=redis_password

# PostgreSQL 密碼
POSTGRES_PASSWORD=postgres_password

# 後端 API (消息來源)
API_WEBHOOK_URL=http://backend:8080/webhook
API_POLL_URL=http://backend:8080/api/messages
API_KEY=your_api_key

# 關鍵字 API
KEYWORDS_URL=http://backend:8080/api/keywords

# 狀態回調
CALLBACK_URL=http://backend:8080/api/callback
```

### 2. 啟動服務

```bash
# 啟動所有服務 (NATS, Redis, PostgreSQL, Bot)
docker-compose up -d

# 查看日誌
docker-compose logs -f bot

# 查看服務狀態
docker-compose ps
```

### 3. 驗證服務

```bash
# 測試 NATS
curl http://localhost:8222/

# 測試 Redis
docker exec -it tgbot-redis redis-cli -a redis_password ping

# 測試 Bot
curl https://api.telegram.org/bot<TOKEN>/getMe
```

---

## 本地開發模式

### 1. 安裝依賴

```bash
npm install
```

### 2. 分開啟動服務

```bash
# 終端 1: 啟動 NATS
docker run -p 4222:4222 nats:2.10

# 終端 2: 啟動 Redis
docker run -p 6379:6379 redis:7-alpine redis-server --requirepass redis_password

# 終端 3: 啟動 Bot
npm run dev
```

### 3. 測試 Bot

在 Telegram 中發送以下命令：
- `/start` - 啟動機器人
- `/help` - 幫助信息
- `/status` - 查看狀態
- `/keywords` - 查看關鍵字列表
- `/limits` - 查看發送限制

---

## 配置說明 (config.yaml)

```yaml
bot:
  token: "${TG_BOT_TOKEN}"          # Telegram Bot Token
  admin_ids: [123456789]             # 管理員 ID
  apiRoot: "https://api.telegram.org"

nats:
  servers: ["nats://nats:4222"]      # NATS 伺服器地址
  user: "${NATS_USER}"
  pass: "${NATS_PASS}"

redis:
  host: "redis"
  port: 6379

ratelimit:
  default_limit: 10                  # 每分鐘最大消息數
  window_seconds: 60                 # 時間窗口 (秒)

keywords:
  refresh_interval: 300000           # 關鍵字刷新間隔 (5分鐘)
  sourceUrl: "${KEYWORDS_URL}"       # 關鍵字 API 地址

autoJoin:
  enabled: true                      # 自動審批入群請求
```

---

## 消息流程

```
[PostgreSQL/API/RSS] → [Message Aggregator] → [JetStream]
                                                         ↓
[Telegram Bot] ← [Distribution Worker] ← [Consumer]
```

### 發布測試消息

```javascript
// 通過 NATS 發布測試消息
const nats = require('nats').connect('nats://localhost:4222');

const message = {
  event_id: "test-123",
  subscription_id: "sub-001",
  source: "manual",
  content: {
    title: "測試消息",
    description: "這是一條測試消息",
    link: "https://example.com"
  },
  targets: {
    telegram: ["YOUR_CHAT_ID"]
  }
};

nats.publish('subscription.events', JSON.stringify(message));
```

---

## 熱更新功能

系統支持以下配置的熱更新：

1. **關鍵字配置** - 自動定時刷新 (`refresh_interval`)
2. **限流配置** - 無需重啟生效
3. **配置檔案** - 修改 `config.yaml` 自動 reload

```bash
# 監聽配置變化
# 當 config.yaml 變更時，系統會自動重載配置
```

---

## 錯誤處理

### 查看錯誤日誌

```bash
# Docker 日誌
docker-compose logs -f bot

# 本地日誌
tail -f logs/app.log
```

### 常見錯誤

| 錯誤 | 解決方式 |
|------|----------|
| `NATS not connected` | 檢查 NATS 服務是否啟動 |
| `Redis connection refused` | 檢查 Redis 密碼是否正確 |
| `Bot token invalid` | 檢查 `.env` 中的 TG_BOT_TOKEN |
| `Rate limit exceeded` | 等待限流窗口重置 |

### 恢復策略

- **崩潰恢復**: Docker `restart: unless-stopped` + JetStream durable consumer
- **消息重試**: 指數退避 (1s → 2s → 4s, 最大 30s)
- **死信隊列**: 失敗消息進入 DLQ Stream

---

## 擴展功能

### 添加 RSS 訂閱

```javascript
// 在 producer.js 中註冊 RSS 源
const { messageProducer } = require('./services/producer');

messageProducer.registerSourceHandler('rss', async () => {
  // 從 RSS 源拉取消息
  const feed = await fetch('https://example.com/rss.xml');
  return parseRSS(feed);
});
```

### 添加新命令

```javascript
// 在 handlers/command.js 中添加
bot.command('mycommand', async (ctx) => {
  await ctx.reply('您的回覆內容');
});
```

---

## 生產環境建議

1. **監控**: 集成 Prometheus + Grafana
2. **日誌**: 使用 ELK 或 Loki
3. **安全**: 啟用 TLS/Nginx 反向代理
4. **備份**: 定期備份 Redis 和 PostgreSQL

---

## API 端點

### 消息格式

**發送 (subscription-events):**
```json
{
  "event_id": "uuid",
  "subscription_id": "sub-123",
  "source": "rss|api|manual",
  "content": {
    "title": "標題",
    "link": "https://...",
    "description": "描述",
    "image": "https://..."
  },
  "targets": {
    "telegram": ["chat_id1", "chat_id2"]
  }
}
```

**回調 (distribution-acks):**
```json
{
  "event_id": "uuid",
  "status": "success|partial|failed",
  "details": [
    {"chat_id": "...", "success": true},
    {"chat_id": "...", "success": false, "error": "..."}
  ]
}
```

---

**版本**: 1.0.0 | **更新**: 2026-03-15