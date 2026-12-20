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
    return res.status(200).send("OK");
  }

  try {
    const dbUrl = (process.env.FIREBASE_DB_URL || "").replace(/\/$/, "");
    const payKey = process.env.WATCHPAY_PAY_KEY || "8979d78b437948f18c14628ff1ad5f41";
    if (!dbUrl) return res.status(500).send("missing_db_url");

    let body = req.body;
    if (typeof body === "string") {
      body = body.trim().startsWith("{")
        ? JSON.parse(body)
        : Object.fromEntries(new URLSearchParams(body));
    }
    body = body || {};

    const orderId = String(body.mchOrderNo || body.mch_order_no || body.order_id || "");
    const statusVal = String(body.tradeResult ?? body.status ?? "").toLowerCase();
    const amount = Number(body.oriAmount ?? body.trade_amount ?? body.amount ?? 0);
    const phone = orderId.includes("_") ? orderId.split("_")[0] : String(body.phone || "");

    if (!orderId || !phone || amount <= 0) {
      return res.status(400).send("missing_fields");
    }

    if (body.sign && process.env.VERIFY_SIGN !== "false") {
      const expected = buildSign(body, payKey);
      if (expected.toLowerCase() !== String(body.sign).toLowerCase()) {
        return res.status(401).send("invalid_sign");
      }
    }

    const isPaid = statusVal === "1" || statusVal === "success" || statusVal === "paid";
    if (!isPaid) return res.status(200).send("success");

    // Duplicate guard
    const dup = await (await fetch(`${dbUrl}/processedOrders/${encodeURIComponent(orderId)}.json`)).json();
    if (dup) return res.status(200).send("success");

    // Update user rechargeBalance (supports array or object in Firebase)
    const usersData = await (await fetch(`${dbUrl}/users.json`)).json();
    if (Array.isArray(usersData)) {
      const idx = usersData.findIndex((u) => u && String(u.mobile || u.phone) === phone);
      if (idx === -1) return res.status(404).send("user_not_found");
      const updated = { ...usersData[idx], rechargeBalance: Number(usersData[idx].rechargeBalance || 0) + amount };
      await fetch(`${dbUrl}/users/${idx}.json`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updated)
      });
    } else if (usersData && typeof usersData === "object") {
      const key = Object.keys(usersData).find((k) => {
        const u = usersData[k];
        return u && (k === phone || String(u.mobile || u.phone) === phone);
      });
      if (!key) return res.status(404).send("user_not_found");
      const updated = { ...usersData[key], rechargeBalance: Number(usersData[key].rechargeBalance || 0) + amount };
      await fetch(`${dbUrl}/users/${encodeURIComponent(key)}.json`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updated)
      });
    } else {
      return res.status(404).send("no_users_node");
    }

    await fetch(`${dbUrl}/processedOrders/${encodeURIComponent(orderId)}.json`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderId, phone, amount, at: new Date().toISOString() })
    });

    await fetch(`${dbUrl}/recharges.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: orderId,
        user: phone,
        amount,
        utr: body.orderNo || orderId,
        date: new Date().toLocaleDateString("en-IN"),
        status: "Approved"
      })
    });

    return res.status(200).send("success");
  } catch (err) {
    return res.status(500).send("error: " + err.message);
  }
}
