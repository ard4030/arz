import TelegramBot from 'node-telegram-bot-api';
import ccxt from 'ccxt';
import moment from 'moment-timezone';

// ======== تنظیمات ربات ========
const token = '7383165096:AAGGjPDjoQgtyl5_VGh8_X1gTNdRqs7ow7I';
const bot = new TelegramBot(token, { polling: true });

// ======== موجودی و معاملات ========
let balance = 1000;
let openTrades = [];
let tradeHistory = [];

// ======== آرایه ارزها ========
const coins = ['BTC/USDT', 'ETH/USDT', 'LTC/USDT', 'BNB/USDT', 'ADA/USDT'];

// ======== نمونه صرافی ========
const exchange = new ccxt.binance({ 
    timeout: 20000, 
    enableRateLimit: true
});

// ======== chatId برای ارسال پیام ========
let chatIdGlobal = null;

// ======== گرفتن قیمت واقعی ========
async function getPrice(coin) {
    try {
        const ticker = await exchange.fetchTicker(coin);
        return ticker.last;
    } catch (err) {
        console.error(`Error getting price for ${coin}: ${err.message}`);
        return null;
    }
}

// ======== اندیکاتورها ========
function calculateRSI(prices, period = 14) {
    if (prices.length < period + 1) return 50;
    let gains = 0, losses = 0;
    for (let i = 1; i <= period; i++) {
        const diff = prices[i] - prices[i - 1];
        if (diff > 0) gains += diff;
        else losses -= diff;
    }
    const avgGain = gains / period;
    const avgLoss = losses / period;
    const rs = avgLoss === 0 ? 0 : avgGain / avgLoss;
    return 100 - (100 / (1 + rs));
}

function calculateEMA(prices, period) {
    const k = 2 / (period + 1);
    let ema = prices[0];
    for (let i = 1; i < prices.length; i++) {
        ema = prices[i] * k + ema * (1 - k);
    }
    return ema;
}

function calculateBollingerBands(prices, period = 20) {
    if (prices.length < period) return { upper: prices[prices.length-1], lower: prices[prices.length-1] };
    const slice = prices.slice(-period);
    const mean = slice.reduce((a,b)=>a+b,0)/period;
    const variance = slice.reduce((a,b)=>a+Math.pow(b-mean,2),0)/period;
    const std = Math.sqrt(variance);
    return { upper: mean + 2*std, lower: mean - 2*std };
}

// ======== تحلیل حرفه‌ای ========
async function analyzeCryptoProfessional(coin) {
    try {
        const ohlcv = await exchange.fetchOHLCV(coin, '1d', undefined, 100);
        const closes = ohlcv.map(c => c[4]);

        const rsi = calculateRSI(closes);
        const emaShort = calculateEMA(closes, 12);
        const emaLong = calculateEMA(closes, 26);
        const macd = emaShort - emaLong;
        const bollinger = calculateBollingerBands(closes, 20);

        let decision = 'HOLD';
        if (rsi < 30 && macd > 0 && closes[closes.length-1] < bollinger.lower) decision = 'BUY';
        else if (rsi > 70 && macd < 0 && closes[closes.length-1] > bollinger.upper) decision = 'SELL';

        return { coin, rsi, emaShort, emaLong, macd, bollinger, decision };
    } catch (err) {
        console.error(`Error analyzing ${coin}: ${err.message}`);
        return { coin, decision: 'HOLD', rsi: 0, macd: 0 };
    }
}

// ======== خرید و فروش شبیه‌سازی ========
async function buy(coin, price) {
    if (balance < 100 || !price) return;
    balance -= 100;
    const trade = { coin, buyPrice: price, amount: 100 / price, type: 'BUY', time: moment().tz('Asia/Tehran').format('YYYY-MM-DD HH:mm:ss') };
    openTrades.push(trade);
    tradeHistory.push(trade);
    if (chatIdGlobal) bot.sendMessage(chatIdGlobal, `💰 Bought ${coin} at ${price.toFixed(2)} USD. Balance: ${balance.toFixed(2)} USD`);
}

async function sell(trade, price) {
    if (!price) return;
    balance += trade.amount * price;
    const tradeRecord = { ...trade, sellPrice: price, type: 'SELL', time: moment().tz('Asia/Tehran').format('YYYY-MM-DD HH:mm:ss') };
    tradeHistory.push(tradeRecord);
    openTrades = openTrades.filter(t => t !== trade);
    if (chatIdGlobal) bot.sendMessage(chatIdGlobal, `💵 Sold ${trade.coin} at ${price.toFixed(2)} USD. Balance: ${balance.toFixed(2)} USD`);
}

// ======== بررسی خرید هر 5 دقیقه ========
async function checkBuy() {
    console.log("checkbuy")
    for (const coin of coins) {
        const alreadyOpen = openTrades.some(t => t.coin === coin);
        if (alreadyOpen) continue;

        const analysis = await analyzeCryptoProfessional(coin);
        if (analysis.decision === 'BUY') {
            const price = await getPrice(coin);
            if (price) await buy(coin, price);
        }else{
            console.log("nobuy")
        }
    }
}

setInterval(checkBuy, 1 * 60 * 1000);

// ======== بررسی فروش هر 1 دقیقه ========
setInterval(async () => {
    for (const trade of [...openTrades]) {
        const currentPrice = await getPrice(trade.coin);
        if (!currentPrice) continue;
        const profitPercent = ((currentPrice - trade.buyPrice) / trade.buyPrice) * 100;
        if (profitPercent >= 1.5) await sell(trade, currentPrice);
    }
}, 60 * 1000);

// ======== دکمه‌ها ========
const mainMenu = {
    reply_markup: {
        inline_keyboard: [
            [{ text: 'Trade History', callback_data: 'history' }],
            [{ text: 'Balance & Open Trades', callback_data: 'status' }],
            [{ text: 'Quick Analyze', callback_data: 'quick_analyze' }]
        ]
    }
};

// ======== ربات تلگرام ========
bot.on('message', (msg) => {
    chatIdGlobal = msg.chat.id;
    bot.sendMessage(chatIdGlobal, `Welcome! Choose an option:`, mainMenu);
});

bot.on('callback_query', async (query) => {
    const chatId = query.message.chat.id;

    try {
        if (query.data === 'history') {
            if (tradeHistory.length === 0) bot.sendMessage(chatId, 'No trades yet.');
            else {
                let text = '📜 Trade History:\n\n';
                tradeHistory.forEach(t => {
                    const priceText = t.type === 'BUY' ? t.buyPrice.toFixed(2) : t.sellPrice?.toFixed(2) ?? 'N/A';
                    text += `${t.coin} | Amount: ${t.amount.toFixed(6)} | ${t.type}: ${priceText} USD | Time: ${t.time}\n`;
                });
                bot.sendMessage(chatId, text);
            }
        } else if (query.data === 'status') {
            let text = `💰 Balance: ${balance.toFixed(2)} USD\nOpen Trades: ${openTrades.length}`;
            bot.sendMessage(chatId, text);
        } else if (query.data === 'quick_analyze') {
            let text = '🔍 Quick Analysis:\n\n';
            for (const coin of coins) {
                const analysis = await analyzeCryptoProfessional(coin);
                const price = await getPrice(coin);
                const priceText = price ? price.toFixed(2) : 'N/A';
                if (analysis.decision === 'BUY') text += `${coin} ✅ BUY\nRSI: ${analysis.rsi.toFixed(2)}, MACD: ${analysis.macd.toFixed(2)}, Price: ${priceText} USD\n\n`;
                else if (analysis.decision === 'SELL') text += `${coin} ❌ SELL/HOLD\nRSI: ${analysis.rsi.toFixed(2)}, MACD: ${analysis.macd.toFixed(2)}, Price: ${priceText} USD\n\n`;
                else text += `${coin} ⚪ HOLD\nRSI: ${analysis.rsi.toFixed(2)}, MACD: ${analysis.macd.toFixed(2)}, Price: ${priceText} USD\n\n`;
            }
            bot.sendMessage(chatId, text);
        }
    } catch (err) {
        console.error('Error handling callback:', err.message);
        bot.sendMessage(chatId, '⚠️ An error occurred. Please try again later.');
    }
});
