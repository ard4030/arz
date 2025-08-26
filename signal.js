import ccxt from "ccxt";
import TelegramBot from "node-telegram-bot-api";

// ----------------- SETTINGS -----------------
const TELEGRAM_TOKEN = "7383165096:AAGGjPDjoQgtyl5_VGh8_X1gTNdRqs7ow7I"; 
const CHAT_ID = "350185075";

const CHECK_INTERVAL_MIN = 15; 
const EXCHANGE_ID = "binance"; 

const PAIR_LIST = [
  "BTC/USDT","ETH/USDT","BNB/USDT","ADA/USDT","SOL/USDT","XRP/USDT",
  "DOGE/USDT","DOT/USDT","LTC/USDT","LINK/USDT","AVAX/USDT","MATIC/USDT","ATOM/USDT","TRX/USDT"
];

const STARTING_CASH_USDT = 1000; 
const ALLOCATION_PER_TRADE_USDT = 100; 

const SMA_SHORT = 3;
const SMA_LONG = 9;
const EMA_SHORT = 3;
const EMA_LONG = 9;
const RSI_PERIOD = 14;

const TAKE_PROFIT_PCT = 1.0; 
const STOP_LOSS_PCT = 1.0;  

// ----------------- TELEGRAM & EXCHANGE -----------------
const bot = new TelegramBot(TELEGRAM_TOKEN, { polling: true });
const exchange = new ccxt[EXCHANGE_ID]({ enableRateLimit: true });

// ----------------- STATE -----------------
const state = {
  cash: STARTING_CASH_USDT,
  positions: [],
  trades: [],
  lastBuySignal: PAIR_LIST.reduce((acc, symbol) => {
    acc[symbol] = "NONE"; // مقدار اولیه برای همه جفت‌ها
    return acc;
  }, {})
};

// ----------------- HELPERS -----------------
function nowStrIR() {
  return new Date().toLocaleString("fa-IR", { timeZone: "Asia/Tehran" });
}

function sma(values, period) {
  if (values.length < period) return null;
  const slice = values.slice(values.length - period);
  return slice.reduce((a, b) => a + b, 0) / period;
}

// EMA اصلاح شده
function ema(values, period) {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let emaPrev = values.slice(0, period).reduce((a, b) => a + b, 0) / period; // میانگین اولیه
  for (let i = period; i < values.length; i++) {
    emaPrev = values[i] * k + emaPrev * (1 - k);
  }
  return emaPrev;
}

// RSI اصلاح شده
function rsi(values, period = RSI_PERIOD) {
  if (values.length <= period) return null;
  let gains = 0, losses = 0;
  for (let i = values.length - period; i < values.length - 1; i++) {
    const change = values[i + 1] - values[i];
    if (change > 0) gains += change;
    else losses -= change;
  }
  if (losses === 0) return 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

function generateId() {
  return Math.random().toString(36).slice(2, 9);
}

// ----------------- RETRY FUNCTIONS -----------------
async function fetchClosePrices(symbol, limit = 50, retries = 3, delayMs = 2000) {
  for (let i = 0; i < retries; i++) {
    try {
      const ohlcv = await exchange.fetchOHLCV(symbol, "15m", undefined, limit);
      return ohlcv.map(c => c[4]);
    } catch (e) {
      console.error(`${symbol} fetch error (attempt ${i + 1}):`, e.message);
      if (i < retries - 1) await new Promise(res => setTimeout(res, delayMs));
      else return null;
    }
  }
}

async function safeSendMessage(chatId, text, options) {
  const retries = 3;
  const delayMs = 2000;
  for (let i = 0; i < retries; i++) {
    try {
      await bot.sendMessage(chatId, text, options);
      return;
    } catch (e) {
      console.error(`Telegram send error (attempt ${i + 1}):`, e.message);
      if (i < retries - 1) await new Promise(res => setTimeout(res, delayMs));
    }
  }
}

// ----------------- TRADING LOGIC -----------------
async function tryOpenPosition(symbol, currentPrice) {
  if (state.cash < ALLOCATION_PER_TRADE_USDT) return;

  const allocatedUSD = ALLOCATION_PER_TRADE_USDT;
  const amount = Number((allocatedUSD / currentPrice).toFixed(8));
  const entryPrice = currentPrice;
  const takeProfit = Number((entryPrice * (1 + TAKE_PROFIT_PCT / 100)).toFixed(8));
  const stopLoss = Number((entryPrice * (1 - STOP_LOSS_PCT / 100)).toFixed(8));
  const id = generateId();

  state.cash -= allocatedUSD;
  state.positions.push({ id, symbol, entryPrice, amount, takeProfit, stopLoss, usd: allocatedUSD });
  const timeIR = nowStrIR();
  state.trades.push({ id, symbol, side: "BUY", price: entryPrice, amount, usd: allocatedUSD, time: timeIR });

  const msg = `🟢 BUY (sim)
Symbol: ${symbol}
Amount: ${amount} (${allocatedUSD} $)
Price: ${entryPrice}
TP: ${takeProfit} | SL: ${stopLoss}
Time(IR): ${timeIR}
Cash left: ${state.cash} $`;

  console.log(msg);
  await safeSendMessage(CHAT_ID, msg);
}

async function tryClosePositions(symbol, currentPrice) {
  const toClose = state.positions.filter(p => p.symbol === symbol && (currentPrice >= p.takeProfit || currentPrice <= p.stopLoss));
  if (toClose.length === 0) return;

  for (const p of toClose) {
    const proceeds = Number((p.amount * currentPrice).toFixed(8));
    state.cash += proceeds;
    state.positions = state.positions.filter(x => x.id !== p.id);
    state.trades.push({ id: p.id, symbol: p.symbol, side: "SELL", price: currentPrice, amount: p.amount, time: nowStrIR() });

    const profitUsd = proceeds - p.usd;
    const msg = `🔴 SELL (sim)
${symbol}
Amount: ${p.amount}
Price: ${currentPrice}
Profit: ${profitUsd.toFixed(2)} USDT
Cash: ${state.cash.toFixed(2)} $
Time(IR): ${nowStrIR()}`;

    console.log(msg);
    await safeSendMessage(CHAT_ID, msg);
  }
}

// ----------------- ANALYSIS -----------------
async function analyzeSymbol(symbol) {
  const closes = await fetchClosePrices(symbol, 50);
  if (!closes) return `${symbol}: ❌ data fetch error`;

  const currentPrice = closes[closes.length - 1];
  const smaShortVal = sma(closes, SMA_SHORT);
  const smaLongVal = sma(closes, SMA_LONG);
  const emaShortVal = ema(closes, EMA_SHORT);
  const emaLongVal = ema(closes, EMA_LONG);
  const rsiValue = rsi(closes);

  const crossedUp = smaShortVal > smaLongVal && emaShortVal > emaLongVal;
  const hasPosition = state.positions.some(p => p.symbol === symbol);

  if (crossedUp && !hasPosition && (rsiValue === null || rsiValue < 70)) return `${symbol}: 🟢 Buy Signal`;
  else if (hasPosition) return `${symbol}: 📈 Position Open — Hold`;
  else return `${symbol}: ⚪ No Buy Signal`;
}

// ----------------- CHECK ALL -----------------
// ----------------- CHECK ALL -----------------
async function checkAll() {
  console.log(`${nowStrIR()} — Start checking...`);

  for (const symbol of PAIR_LIST) {
    const closes = await fetchClosePrices(symbol, 50);
    if (!closes) continue;

    const currentPrice = closes[closes.length - 1];

    // ابتدا بررسی کنیم آیا نیاز به بستن داریم
    await tryClosePositions(symbol, currentPrice);

    // تحلیل سیگنال
    const analysis = await analyzeSymbol(symbol);

    // وضعیت فعلی و سیگنال قبلی
    const hasPosition = state.positions.some(p => p.symbol === symbol);
    const prevSignal = state.lastBuySignal[symbol];

    // فقط وقتی سیگنال خرید واقعی داریم و پیش از آن خرید انجام نشده است، خرید انجام شود
    if (analysis.includes("🟢 Buy Signal") && !hasPosition && prevSignal !== "BUY") {
      await tryOpenPosition(symbol, currentPrice);
      state.lastBuySignal[symbol] = "BUY"; // علامت می‌زنیم که خرید انجام شد
    } 
    // وقتی سیگنال خرید از بین رفت، فلگ ریست شود
    else if (!analysis.includes("🟢 Buy Signal")) {
      state.lastBuySignal[symbol] = "NONE";
    }
  }

  console.log(`${nowStrIR()} — End checking`);
}

// ----------------- TELEGRAM MENU -----------------
function getMenuKeyboard() {
  return {
    reply_markup: {
      inline_keyboard: [
        [{ text: "📜 Trade History", callback_data: "history" }],
        [{ text: "💰 Cash Balance", callback_data: "cash" }],
        [{ text: "📊 Analyze Coins", callback_data: "analyze" }]
      ]
    }
  };
}

bot.onText(/\/menu/, (msg) => {
  bot.sendMessage(msg.chat.id, "Select an option:", getMenuKeyboard());
});

bot.on("callback_query", async (query) => {
  const data = query.data;

  if (data === "history") {
    if (state.trades.length === 0) {
      await safeSendMessage(query.message.chat.id, "📜 No trades yet.");
    } else {
      const text = state.trades.map(t => {
        return `${t.side} ${t.symbol}
Amount: ${t.amount}
USD: ${t.usd ? t.usd : "-"}
Price: ${t.price}
Time(IR): ${t.time}`;
      }).join("\n\n");
      await safeSendMessage(query.message.chat.id, `📜 Trade History:\n\n${text}`);
    }
  }

  if (data === "cash") {
    await safeSendMessage(query.message.chat.id, `💰
Cash: ${state.cash.toFixed(2)} $`);
  }

  if (data === "analyze") {
    let result = "📊 Coin Analysis:\n";
    for (const symbol of PAIR_LIST) {
      result += (await analyzeSymbol(symbol)) + "\n";
    }
    await safeSendMessage(query.message.chat.id, result);
  }
});

// ----------------- SCHEDULER -----------------
async function startScheduler() {
  await checkAll();
  setInterval(checkAll, CHECK_INTERVAL_MIN * 60 * 1000);
  console.log(`Scheduler started — running every ${CHECK_INTERVAL_MIN} minutes.`);
}

startScheduler();
