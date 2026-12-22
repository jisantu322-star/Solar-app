import crypto from 'crypto';

const FIREBASE_DB_URL = (process.env.FIREBASE_DB_URL || 'https://solar-a557f-default-rtdb.firebaseio.com').replace(/\/$/, '');

function md5Sign(params, key) {
  const sortedKeys = Object.keys(params)
    .filter((k) => k !== 'sign' && k !== 'signType' && k !== 'sign_type' && params[k] !== '' && params[k] !== undefined && params[k] !== null)
    .sort();
  const str = sortedKeys.map((k) => `${k}=${params[k]}`).join('&') + `&key=${key}`;
  return crypto.createHash('md5').update(str).digest('hex').toLowerCase();
}

export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).send('method not allowed');
  }

  try {
    const body = req.method === 'POST' ? (req.body || {}) : (req.query || {});
    const payload = typeof body === 'string' ? JSON.parse(body) : body;

    const orderId = String(payload.mchOrderNo || payload.orderId || payload.out_trade_no || '').trim();
    const tradeResult = String(payload.tradeResult || payload.status || payload.payStatus || '').trim();
    const amount = Number(payload.amount || payload.oriAmount || payload.orderAmount || 0);
    const receivedSign = String(payload.sign || '').toLowerCase();

    if (!orderId) {
      return res.status(400).send('missing orderId');
    }

    // Fetch WatchPay key from Firebase or env
    let apiKey = process.env.WATCHPAY_API_KEY || process.env.PAY_KEY || '';
    if (!apiKey) {
      try {
        const gwRes = await fetch(`${FIREBASE_DB_URL}/gateways/watchpay.json`);
        const gw = await gwRes.json();
        if (gw?.apiKey) apiKey = String(gw.apiKey);
      } catch (_) {}
    }

    // Verify MD5 signature if key and sign are present
    if (apiKey && receivedSign) {
      const expectedSign = md5Sign(payload, apiKey);
      if (expectedSign !== receivedSign) {
        return res.status(403).send('invalid sign');
      }
    }

    // WatchPay tradeResult: "1" means payment success
    const isSuccess = tradeResult === '1' || tradeResult.toLowerCase() === 'success' || tradeResult.toLowerCase() === 'paid';
    if (!isSuccess) {
      return res.status(200).send('success');
    }

    // Fetch existing recharge record
    const recRes = await fetch(`${FIREBASE_DB_URL}/recharges/${encodeURIComponent(orderId)}.json`);
    const existingRec = await recRes.json();

    if (existingRec && existingRec.status === 'Approved' && existingRec.notified) {
      return res.status(200).send('success');
    }

    const phone = String(existingRec?.phone || existingRec?.user || orderId.split('_')[1] || '').replace(/\D/g, '');
    const finalAmount = amount > 0 ? amount : Number(existingRec?.amount || 0);
    const timeIST = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true });

    // 1. Update recharge record status to Approved
    await fetch(`${FIREBASE_DB_URL}/recharges/${encodeURIComponent(orderId)}.json`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: 'Approved',
        paidAt: timeIST,
        utr: String(payload.orderNo || payload.tradeNo || existingRec?.utr || 'WatchPay'),
      }),
    });

    // 2. Credit user rechargeBalance (only once)
    let userName = phone ? `User ${phone.slice(-4)}` : 'Solar User';
    if (phone && (!existingRec || existingRec.status !== 'Approved')) {
      const uRes = await fetch(`${FIREBASE_DB_URL}/users/${encodeURIComponent(phone)}.json`);
      const userData = await uRes.json();
      if (userData && typeof userData === 'object') {
        userName = userData.name || userName;
        const nextRecBal = Number(userData.rechargeBalance || 0) + finalAmount;
        const activities = Array.isArray(userData.activities) ? userData.activities : [];
        activities.unshift({
          title: `Recharge Success (${orderId})`,
          amount: finalAmount,
          type: 'recharge',
          date: timeIST,
        });
        await fetch(`${FIREBASE_DB_URL}/users/${encodeURIComponent(phone)}.json`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rechargeBalance: nextRecBal, activities }),
        });
      }
    }

    // 3. Send Telegram notification only once on payment success
    if (phone && !existingRec?.notified) {
      const proto = req.headers['x-forwarded-proto'] || 'https';
      const host = req.headers.host;
      if (host) {
        const tgRes = await fetch(`${proto}://${host}/api/telegram-notify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            eventType: 'recharge',
            phone,
            amount: finalAmount,
            extra: {
              userId: phone,
              name: userName,
              gateway: 'WatchPay',
              orderId,
              status: 'Approved',
              date: timeIST,
            },
          }),
        });
        if (tgRes.ok) {
          await fetch(`${FIREBASE_DB_URL}/recharges/${encodeURIComponent(orderId)}.json`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ notified: true }),
          });
        }
      }
    }

    return res.status(200).send('success');
  } catch (err) {
    console.error('Webhook error:', err);
    return res.status(500).send('error');
  }
}
