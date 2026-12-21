const crypto = require('crypto');

const DEFAULT_FIREBASE_DB_URL =
  'https://milkberry-app-default-rtdb.asia-southeast1.firebasedatabase.app';

function verifySign(params, secretKey) {
  const receivedSign = params.sign;
  if (!receivedSign || !secretKey) return false;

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

  const str =
    sortedKeys.map((k) => `${k}=${params[k]}`).join('&') + `&key=${secretKey}`;
  const computed = crypto.createHash('md5').update(str).digest('hex').toLowerCase();
  return computed === String(receivedSign).toLowerCase();
}

function parseBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.trim()) {
    try {
      return JSON.parse(req.body);
    } catch (_) {
      const params = {};
      const searchParams = new URLSearchParams(req.body);
      for (const [k, v] of searchParams.entries()) params[k] = v;
      return params;
    }
  }
  return {};
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).send('Method not allowed');
  }

  const payKey = process.env.WATCHPAY_PAY_KEY || '';
  const dbUrl = (process.env.FIREBASE_DB_URL || DEFAULT_FIREBASE_DB_URL).replace(
    /\/$/,
    ''
  );
  const params = parseBody(req);

  if (!verifySign(params, payKey)) {
    return res.status(400).send('invalid sign');
  }

  const orderNo = String(params.mchOrderNo || params.mch_order_no || '');
  const amt = Number(params.amount || params.trade_amount || 0);

  if (String(params.tradeResult) === '1' && dbUrl && orderNo) {
    try {
      const recRes = await fetch(`${dbUrl}/recharges.json`);
      const recData = await recRes.json();

      if (recData && typeof recData === 'object') {
        let targetKey = null;
        let targetOrder = null;

        if (Array.isArray(recData)) {
          const idx = recData.findIndex((r) => r && r.orderId === orderNo);
          if (idx >= 0) {
            targetKey = String(idx);
            targetOrder = recData[idx];
          }
        } else {
          for (const [k, r] of Object.entries(recData)) {
            if (r && (r.orderId === orderNo || k === orderNo)) {
              targetKey = k;
              targetOrder = r;
              break;
            }
          }
        }

        if (targetKey !== null && targetOrder && targetOrder.status !== 'Approved') {
          const creditAmt = Number(targetOrder.amount || amt || 0);

          await fetch(`${dbUrl}/recharges/${encodeURIComponent(targetKey)}.json`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'Approved' }),
          });

          const phone = String(targetOrder.phone || targetOrder.user || '').trim();
          if (phone && creditAmt > 0) {
            const userRes = await fetch(
              `${dbUrl}/users/${encodeURIComponent(phone)}.json`
            );
            const userData = await userRes.json();
            if (userData && typeof userData === 'object') {
              const nextBal =
                Number(userData.rechargeBalance || 0) + creditAmt;
              await fetch(
                `${dbUrl}/users/${encodeURIComponent(phone)}.json`,
                {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ rechargeBalance: nextBal }),
                }
              );
            }
          }
        }
      }
    } catch (err) {
      console.error('Webhook Firebase sync error:', err);
    }
  }

  return res.status(200).send('success');
};
