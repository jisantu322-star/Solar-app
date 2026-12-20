import crypto from "crypto";

function verifySign(params, secretKey) {
  const receivedSign = String(params.sign || "").trim().toLowerCase();
  if (!receivedSign || !secretKey) return false;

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

  const str =
    sortedKeys.map((k) => `${k}=${params[k]}`).join("&") + `&key=${secretKey}`;
  const computed = crypto.createHash("md5").update(str).digest("hex").toLowerCase();
  return computed === receivedSign;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).send("Method not allowed");
  }

  const payKey = (process.env.WATCHPAY_PAY_KEY || "").trim();
  const dbUrl = (
    process.env.FIREBASE_DB_URL || "https://solar-a557f-default-rtdb.firebaseio.com"
  ).replace(/\/+$/, "");
  const params = req.body || {};

  if (!verifySign(params, payKey)) {
    return res.status(400).send("invalid sign");
  }

  const orderId = String(params.mchOrderNo || params.mch_order_no || "").trim();
  const tradeResult = String(params.tradeResult ?? params.status ?? "");
  const amount = Number(params.amount || params.trade_amount || 0);

  if (tradeResult === "1" && orderId) {
    try {
      const rechargeRes = await fetch(`${dbUrl}/recharges/${encodeURIComponent(orderId)}.json`);
      const recharge = await rechargeRes.json();

      if (recharge && recharge.status !== "paid") {
        await fetch(`${dbUrl}/recharges/${encodeURIComponent(orderId)}.json`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: "paid",
            paidAmount: amount || Number(recharge.amount || 0),
            paidAt: Date.now()
          })
        });

        const phone = String(recharge.phone || "").replace(/\D/g, "");
        const creditAmount = amount || Number(recharge.amount || 0);

        if (phone && creditAmount > 0) {
          const balRes = await fetch(
            `${dbUrl}/users/${encodeURIComponent(phone)}/rechargeBalance.json`
          );
          const currentBal = Number((await balRes.json()) || 0);

          await fetch(`${dbUrl}/users/${encodeURIComponent(phone)}/rechargeBalance.json`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(currentBal + creditAmount)
          });
        }
      }
    } catch (err) {
      console.error("WEBHOOK_DB_ERR", err);
    }
  }

  return res.status(200).send("success");
}
