require("dotenv").config();
const WebSocket = require("ws");
const ccxt = require("ccxt");

// CONFIG
const START = 10; // Montant USDT par arbitrage
const FEE = 0.001; // 0.1% par trade
const MIN_PROFIT = 0.002; // 0.2% min
const LIQUID = ["BTC", "ETH", "BNB", "SOL", "ADA", "XRP", "USDT"];

const binance = new ccxt.binance({
  apiKey: process.env.BINANCE_API_KEY,
  secret: process.env.BINANCE_SECRET_KEY,
  enableRateLimit: true,
});

// Fees
const afterFee = (a) => a * (1 - FEE);

// Live prices storage
const prices = {}; // { "BTC/USDT": {bid, ask} }

// Connect WebSocket
function connectWS(symbols) {
  const streams = symbols.map(
    (s) => s.replace("/", "").toLowerCase() + "@bookTicker"
  );
  const url = `wss://stream.binance.com:9443/stream?streams=${streams.join(
    "/"
  )}`;

  const ws = new WebSocket(url);

  ws.on("message", (raw) => {
    const msg = JSON.parse(raw).data;
    if (!msg || !msg.s) return;

    const pair = msg.s.replace(/USDT/g, "USDT/").replace("USDT/", "USDT"); // ajustement
    const symbol = pair.slice(0, 3) + "/" + pair.slice(3);

    prices[symbol] = {
      bid: parseFloat(msg.b),
      ask: parseFloat(msg.a),
    };
  });

  ws.on("open", () => console.log("✅ WebSocket connecté"));
  ws.on("close", () => {
    console.log("❌ WS fermé, reconnexion ...");
    setTimeout(() => connectWS(symbols), 2000);
  });
}

// Build triangles
async function buildTriangles() {
  const markets = await binance.loadMarkets();
  const usdtMarkets = Object.values(markets).filter((m) => m.quote === "USDT");

  const triangles = [];

  usdtMarkets.forEach((A) => {
    const tokenA = A.base;
    if (!LIQUID.includes(tokenA)) return;

    Object.values(markets).forEach((B) => {
      if (B.base === tokenA && B.quote !== "USDT" && LIQUID.includes(B.quote)) {
        const tokenB = B.quote;
        const pair3 = `${tokenB}/USDT`;
        if (markets[pair3]) {
          triangles.push([A.symbol, B.symbol, pair3]);
        }
      }
    });
  });

  return triangles;
}

// Convert amount automatically selon la paire
function convert(amount, fromToken, pair) {
  const p = prices[pair];
  if (!p) return null;

  const [base, quote] = pair.split("/");

  if (fromToken === base) {
    // On vend base -> on reçoit quote
    return afterFee(amount * p.bid);
  } else if (fromToken === quote) {
    // On achète base avec quote
    return afterFee(amount / p.ask);
  }

  return null; // impossible
}

// Fast evaluation triangle
function fastEvaluateTriangle([PAIR1, PAIR2, PAIR3]) {
  const p1 = prices[PAIR1];
  const p2 = prices[PAIR2];
  const p3 = prices[PAIR3];
  if (!p1 || !p2 || !p3) return null;

  const START_TOKEN = "USDT";

  const tokenA = PAIR1.replace("USDT", "").replace("/", "");
  const qtyA = convert(START, START_TOKEN, PAIR1);
  if (!qtyA) return null;

  const tokenB =
    PAIR2.split("/")[0] === tokenA ? PAIR2.split("/")[1] : PAIR2.split("/")[0];
  const qtyB = convert(qtyA, tokenA, PAIR2);
  if (!qtyB) return null;

  const finalUSDT = convert(qtyB, tokenB, PAIR3);
  if (!finalUSDT) return null;

  const profit = finalUSDT - START;
  return { finalUSDT, profit };
}

// Execute trades
async function executeTriangle([PAIR1, PAIR2, PAIR3]) {
  try {
    // Step 1
    const tokenA = PAIR1.replace("USDT", "").replace("/", "");
    const amountA = START / prices[PAIR1].ask;
    const side1 = PAIR1.split("/")[0] === "USDT" ? "buy" : "sell";
    const o1 = await binance.createOrder(PAIR1, "market", side1, amountA);
    const qtyA = o1.filled;

    // Step 2
    const tokenB =
      PAIR2.split("/")[0] === tokenA
        ? PAIR2.split("/")[1]
        : PAIR2.split("/")[0];
    const side2 = PAIR2.split("/")[0] === tokenA ? "buy" : "sell";
    const o2 = await binance.createOrder(PAIR2, "market", side2, qtyA);
    const qtyB = o2.filled;

    // Step 3
    const side3 = PAIR3.split("/")[0] === tokenB ? "sell" : "buy";
    await binance.createOrder(PAIR3, "market", side3, qtyB);

    console.log("✅ Arbitrage exécuté :", [PAIR1, PAIR2, PAIR3].join(" → "));
  } catch (e) {
    console.log("❌ Trade error:", e.message);
  }
}

// Main loop
async function start() {
  console.log("🚀 Bot WebSocket Ultra-Rapide lancé");

  const triangles = await buildTriangles();
  const allSymbols = [...new Set(triangles.flat())];
  connectWS(allSymbols);

  setInterval(async () => {
    for (const tri of triangles) {
      const result = fastEvaluateTriangle(tri);
      if (!result) continue;

      if (result.profit > START * MIN_PROFIT) {
        console.log("\n🔥 OPPORTUNITÉ !");
        console.log("Triangle :", tri.join(" → "));
        console.log("Profit :", result.profit.toFixed(6), "USDT");

        await executeTriangle(tri);
      }
    }
  }, 2000);
}

start();
