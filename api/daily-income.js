export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = req.headers.authorization || '';
    const querySecret = req.query?.secret || '';
    if (auth !== `Bearer ${secret}` && querySecret !== secret) {
      return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }
  }

  const dbUrl = (
    process.env.FIREBASE_DB_URL ||
    'https://solar-a557f-default-rtdb.firebaseio.com'
  ).replace(/\/$/, '');

  const todayIST = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
  }).format(new Date());

  const nowIST = new Date().toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour12: true,
  });

  try {
    const usersRes = await fetch(`${dbUrl}/users.json`);
    const usersMap = (await usersRes.json()) || {};

    let updatedUsers = 0;
    let totalCredited = 0;

    for (const [key, rawUser] of Object.entries(usersMap)) {
      if (!rawUser || typeof rawUser !== 'object') continue;
      const phone = String(rawUser.phone || key || '').trim();
      const orders = Array.isArray(rawUser.orders) ? rawUser.orders : [];
      if (!phone || !orders.length) continue;

      if (rawUser.lastIncomeDate === todayIST) continue;

      let credited = 0;
      const nextOrders = orders.map((order) => {
        const daysLeft = Number(order?.daysLeft || 0);
        const daily = Number(order?.daily || 0);
        if (daysLeft > 0 && daily > 0) {
          credited += daily;
          return {
            ...order,
            daysLeft: daysLeft - 1,
            earned: Number(order?.earned || 0) + daily,
          };
        }
        return order;
      });

      if (credited <= 0) continue;

      const activities = Array.isArray(rawUser.activities) ? rawUser.activities : [];
      activities.unshift({
        title: `Daily Income (${todayIST})`,
        amount: credited,
        type: 'income',
        date: nowIST,
      });

      const nextBalance = Number(rawUser.balance || 0) + credited;
      const nextTotalIncome = Number(rawUser.totalIncome || 0) + credited;

      await fetch(`${dbUrl}/users/${encodeURIComponent(phone)}.json`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orders: nextOrders,
          balance: nextBalance,
          totalIncome: nextTotalIncome,
          lastIncomeDate: todayIST,
          activities,
        }),
      });

      updatedUsers += 1;
      totalCredited += credited;
    }

    return res.status(200).json({
      ok: true,
      dateIST: todayIST,
      updatedUsers,
      totalCredited,
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err.message || 'Cron failed',
    });
  }
}
