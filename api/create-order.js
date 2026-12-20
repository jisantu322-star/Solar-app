import crypto from "crypto";

function buildSign(params, key) {
  const sortedKeys = Object.keys(params)
    .filter(
      (k) =>
        params[k] !== undefined &&
        params[k] !== null &&
        params[k] !== "" &&
        k !== "sign" &&
        k !== "sign_type"
    )
    .sort();
  const base = sortedKeys.map((k) => `${k}=${params[k]}`).join("&") + `&key=${key}`;
  return crypto.createHash("md5").update(base).digest("hex").toLowerCase();
}

function extractPayUrl(gwJson) {
  if (!gwJson || typeof gwJson !== "object") return "";
  const candidates = [
    gwJson.payUrl,
    gwJson.pay_url,
    gwJson.uniqueUrl,
    gwJson.uniqueurl,
    gwJson.url,
    gwJson.qrcode,
    gwJson.data?.payUrl,
    gwJson.data?.pay_url,
    gwJson.data?.uniqueUrl,
    gwJson.data?.uniqueurl,
    gwJson.data?.url,
    gwJson.result?.payUrl,
    gwJson.result?.url
  ];
  for (const val of candidates) {
    if (typeof val === "string" && val.trim().startsWith("http")) {
      return val.trim();
    }
  }
  return "";
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    const { amount, phone } = req.body || {};
    const numAmount = Number(amount);
    const cleanPhone = String(phone || "").replace(/\D/g, "");

    if (!numAmount || numAmount < 250) {
      return res.status(400).json({ ok: false, msg: "Minimum recharge ₹250 hai" });
    }
    if (!cleanPhone) {
      return res.status(400).json({ ok: false, msg: "Phone number required" });
    }

    const mchId = process.env.WATCHPAY_MCH_ID;
    const payKey = process.env.WATCHPAY_PAY_KEY;
    const payUrl = process.env.WATCHPAY_PAY_URL || "https://api.wataiglobal.com/pay/web";
    const payType = process.env.WATCHPAY_PAY_TYPE || "101";

    if (!mchId || !payKey) {
      return res.status(500).json({
        ok: false,
        msg: "WATCHPAY_MCH_ID ya WATCHPAY_PAY_KEY missing hai"
      });
    }

    const proto = req.headers["x-forwarded-proto"] || "https";
    const host = req.headers["x-forwarded-host"] || req.headers.host;
    const notifyUrl = process.env.WATCHPAY_NOTIFY_URL || `${proto}://${host}/api/webhook`;
    const mchOrderNo = `SOL${Date.now()}${Math.floor(100 + Math.random() * 900)}`;

    const payload = {
      mch_id: mchId,
      mch_order_no: mchOrderNo,
      pay_type: payType,
      trade_amount: numAmount.toFixed(2),
      order_date: new Date().toISOString().slice(0, 19).replace("T", " "),
      notify_url: notifyUrl,
      goods_name: `Solar Recharge ${cleanPhone}`,
      attach: cleanPhone
    };

    payload.sign = buildSign(payload, payKey);
    payload.sign_type = "MD5";

    const formBody = new URLSearchParams(
      Object.fromEntries(
        Object.entries(payload).map(([k, v]) => [k, String(v)])
      )
    );

    const gwRes = await fetch(payUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json, text/plain, */*",
        "User-Agent": "Mozilla/5.0"
      },
      body: formBody.toString()
    });

    const rawText = await gwRes.text();
    let gwJson = {};
    try {
      gwJson = JSON.parse(rawText);
    } catch {
      gwJson = { rawPreview: rawText.replace(/\s+/g, " ").trim().slice(0, 300) };
    }

    const payLink = extractPayUrl(gwJson);
    const msg = gwJson.msg || gwJson.message || gwJson.errorMsg || gwJson.error || "";

    console.log("WATCHPAY_RESP", {
      httpStatus: gwRes.status,
      payUrlFound: Boolean(payLink),
      gwJson
    });

    return res.status(200).json({
      ok: Boolean(payLink),
      orderId: mchOrderNo,
      payUrl: payLink,
      uniqueUrl: payLink,
      code: gwJson.code ?? gwJson.status ?? null,
      msg: payLink ? "" : (msg || "Recharge gateway response pending"),
      gateway: gwJson
    });
  } catch (err) {
    console.error("CREATE_ORDER_ERR", err);
    return res.status(500).json({
      ok: false,
      msg: err?.message || "Create order failed"
    });
  }
}
