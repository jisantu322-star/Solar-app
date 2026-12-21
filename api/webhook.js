export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const dbUrl = (process.env.FIREBASE_DB_URL || 'https://solar-a557f-default-rtdb.firebaseio.com').replace(/\/$/, '');

  try {
    let payload = {};
    if (req.method === 'GET') {
      payload = req.query || {};
    } else if (typeof req.body === 'string') {
      try {
        payload = JSON.parse(req.body);
      } catch (_) {
        const params = new URLSearchParams(req.body);
        payload = Object.fromEntries(params.entries());
      }
    } else {
      payload = req.body || {};
    }

    const orderId = String(
      payload.orderId ||
      payload.mchOrderNo ||
      payload.out_trade_no ||
      payload.order_no ||
      payload.txnId ||
      ''
    ).trim();

    const rawStatus = String(
      payload.status ||
      payload.tradeStatus ||
      payload.payStatus ||
      payload.state ||
      payload.code ||
      ''
    )
      .trim()
      .toLowerCase();

    const isSuccess = ['paid', 'success', 'succeeded', 'completed', 'complete', 'ok', '1', '2'].includes(rawStatus);

    if (!orderId) {
      return res.status(400).json({ ok: false, error: 'orderId missing' });
    }

    const recRes = await fetch(`${dbUrl}/recharges/${encodeURIComponent(orderId)}.json`);
    const existingRec = (await recRes.json()) || {};

    const phone = String(
      payload.phone ||
      existingRec.phone ||
      existingRec.user ||
      (orderId.startsWith('SP_') ? orderId.split('_')[1] : '') ||
      ''
    )
      .replace(/\D/g, '');

    const amount = Number(
      payload.amount ??
      payload.tradeAmount ??
      payload.money ??
      existingRec.amount ??
      0
    );

    const gateway = String(payload.gateway || existingRec.gateway || 'WatchPay');

    if (!isSuccess) {
      await fetch(`${dbUrl}/recharges/${encodeURIComponent(orderId)}.json`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId,
          phone,
          amount,
          gateway,
          status: rawStatus ? rawStatus.toUpperCase() : 'PENDING',
          updatedAt: new Date().toISOString(),
        }),
      });
      return res.status(200).json({ ok: true, status: 'pending_or_non_success' });
    }

    const alreadyPaid =
      String(existingRec.status || '').toLowerCase() === 'paid' ||
      String(existingRec.status || '').toLowerCase() === 'completed';

    if (!alreadyPaid && phone && amount > 0) {
      const userRes = await fetch(`${dbUrl}/users/${encodeURIComponent(phone)}.json`);
      const userData = (await userRes.json()) || { phone };

      const nextRechargeBal = Number(userData.rechargeBalance || 0) + amount;
      const nextBal = Number(userData.balance || 0) + amount;
      const activities = Array.isArray(userData.activities) ? userData.activities : [];

      activities.unshift({
        title: `Recharge Success (${orderId})`,
        amount,
        type: 'recharge',
        date: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true }),
      });

      await fetch(`${dbUrl}/users/${encodeURIComponent(phone)}.json`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone,
          rechargeBalance: nextRechargeBal,
          balance: nextBal,
          activities,
        }),
      });
    }

    await fetch(`${dbUrl}/recharges/${encodeURIComponent(orderId)}.json`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orderId,
        phone,
        amount,
        gateway,
        status: 'Paid',
        paidAt: new Date().toISOString(),
      }),
    });

    const token = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_REC_CHANNEL_ID || process.env.TELEGRAM_CHANNEL_ID;

    if (token && chatId && !existingRec.telegramNotified) {
      let holderName = `User ${phone.slice(-4) || 'Solar'}`;
      if (phone) {
        try {
          const uRes = await fetch(`${dbUrl}/users/${encodeURIComponent(phone)}.json`);
          const uObj = await uRes.json();
          if (uObj?.bank?.holder) holderName = String(uObj.bank.holder);
        } catch (_) {}
      }

      const text =
        `🔔 <b>Funds Added Successfully</b> 🔔\n` +
        `━━━━━━━━━━━━━━━━━━━━\n` +
        `👤 User ID: <code>${phone || '-'}</code>\n` +
        `🙂 Name: <code>${holderName}</code>\n` +
        `📞 Phone: <code>${phone || '-'}</code>\n` +
        `💰 Amount: <b>₹${Number(amount || 0).toFixed(2)}</b>\n` +
        `🏦 Gateway: <b>${gateway}</b>\n` +
        `📅 Transaction ID: <code>${orderId}</code>`;

      const tgRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        }),
      });

      const tgData = await tgRes.json().catch(() => ({}));
      if (tgRes.ok && tgData.ok) {
        await fetch(`${dbUrl}/recharges/${encodeURIComponent(orderId)}.json`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ telegramNotified: true }),
        });
      }
    }

    return res.status(200).json({ ok: true, status: 'paid' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || 'Webhook error' });
  }
}
