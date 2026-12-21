const crypto = require('crypto');

function makeSign(params, secretKey) {
  const sortedKeys = Object.keys(params)
    .filter(
      (k) =>
        params[k] !== undefined &&
        params[k] !== null &&
        params[k] !== '' &&
        k !== 'sign' &&
        k !== 'sign_type'
    )
    .sort();

  const str = sortedKeys.map((k) => `${k}=${params[k]}`).join('&') + `&key=${secretKey}`;
  return crypto.createHash('md5').update(str).digest('hex');
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { amount, phone, userId, orderId } = req.body || {};
    const numAmt = Number(amount);
    if (!numAmt || numAmt <= 0) {
      return res.status(400).json({ error: 'Invalid amount' });
    }

    const domain = process.env.WATCHPAY_DOMAIN || 'https://api.wataiglobal.com';
    const mchId = process.env.WATCHPAY_MCH_ID || '';
    const payKey = process.env.WATCHPAY_PAY_KEY || '';
    if (!mchId || !payKey) {
      return res.status(500).json({ error: 'WatchPay credentials missing in env' });
    }

    const proto = req.headers['x-forwarded-proto'] || 'https';
    const siteUrl = `${proto}://${req.headers.host}`;
    const finalOrderId = orderId || `SP_${userId || phone || 'USER'}_${Date.now()}`;
    const orderDate = new Date().toISOString().replace('T', ' ').substring(0, 19);

    const payload = {
      version: '1.0',
      mch_id: mchId,
      notify_url: `${siteUrl}/api/webhook`,
      page_url: `${siteUrl}/`,
      mch_order_no: finalOrderId,
      pay_type: '101',
      trade_amount: numAmt.toFixed(2),
      order_date: orderDate,
      goods_name: 'Solar Power Recharge',
    };

    payload.sign = makeSign(payload, payKey);
    payload.sign_type = 'MD5';

    const apiRes = await fetch(`${domain}/pay/web`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(payload).toString(),
    });

    const rawText = await apiRes.text();
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      return res.status(502).json({ error: 'Invalid gateway response', raw: rawText.slice(0, 300) });
    }

    const payUrl =
      data.payInfo ||
      data.payUrl ||
      data.url ||
      (data.data && (data.data.payInfo || data.data.payUrl || data.data.url)) ||
      null;

    return res.status(200).json({ ...data, payUrl, orderId: finalOrderId });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
