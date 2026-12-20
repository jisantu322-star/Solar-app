import crypto from "crypto";

function md5(str) {
  return crypto.createHash("md5").update(str).digest("hex");
}

function buildSign(params, secretKey) {
  const keys = Object.keys(params)
    .filter((k) => k !== "sign" && k !== "sign_type" && params[k] !== "" && params[k] != null)
    .sort();
  const base = keys.map((k) => `${k}=${params[k]}`).join("&");
  return md5(`${base}&key=${secretKey}`);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const amt = Number(body.amount || 0);
    const phone = String(body.phone || "").replace(/\D/g, "");

    if (!amt || amt < 1 || !phone) {
      return res.status(400).json({ ok: false, error: "Invalid amount or phone" });
    }

    const mchId = process.env.WATCHPAY_MCH_ID || "222887002";
    const payKey = process.env.WATCHPAY_PAY_KEY || "8979d78b437948f18c14628ff1ad5f41";
    const payUrl = process.env.WATCHPAY_PAY_URL || "https://api.wataiglobal.com/pay/web";
    const payType = process.env.WATCHPAY_PAY_TYPE || "101";

    const host = req.headers["x-forwarded-host"] || req.headers.host;
    const proto = req.headers["x-forwarded-proto"] || "https";
    const notifyUrl = `${proto}://${host}/api/webhook`;

    const mchOrderNo = `${phone}_${Date.now()}`;
    const payload = {
      mch_id: mchId,
      mch_order_no: mchOrderNo,
      pay_type: payType,
      trade_amount: amt.toFixed(2),
      order_date: new Date().toISOString().slice(0, 19).replace("T", " "),
      notify_url: notifyUrl,
      goods_name: "Solar Recharge"
    };
    payload.sign = buildSign(payload, payKey);
    payload.sign_type = "MD5";

    const gwRes = await fetch(payUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(payload).toString()
    });

    const text = await gwRes.text();
    let gwJson = {};
    try { gwJson = JSON.parse(text); } catch (_) { gwJson = { raw: text }; }

    const payLink = gwJson.payUrl || gwJson.pay_url || gwJson.url || gwJson.data?.payUrl || "";
    return res.status(200).json({
      ok: Boolean(payLink),
      orderId: mchOrderNo,
      payUrl: payLink,
      gateway: gwJson
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
}
