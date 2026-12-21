const DEFAULT_FIREBASE_DB_URL =
  'https://milkberry-app-default-rtdb.asia-southeast1.firebasedatabase.app';

module.exports = async function handler(req, res) {
  const dbUrl = (process.env.FIREBASE_DB_URL || DEFAULT_FIREBASE_DB_URL).replace(
    /\/$/,
    ''
  );

  if (
    process.env.CRON_SECRET &&
    req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`
  ) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const [usersRes, plansRes] = await Promise.all([
      fetch(`${dbUrl}/users.json`),
      fetch(`${dbUrl}/userPlans.json`),
    ]);

    const usersData = await usersRes.json();
    const allPlansData = await plansRes.json();

    if (!usersData || !allPlansData) {
      return res.status(200).json({ message: 'No users or plans found.' });
    }

    const updates = {};
    let creditedUsers = 0;
    let totalAmountPaid = 0;
    const now = Date.now();

    const entries = Array.isArray(usersData)
      ? usersData.map((u, i) => [String(i), u])
      : Object.entries(usersData);

    for (const [key, user] of entries) {
      if (!user || user.blocked) continue;

      const lookupKey = user.id || user.phone || key;
      const userPlans = allPlansData[lookupKey];
      if (!userPlans || typeof userPlans !== 'object') continue;

      let addAmount = 0;

      for (const [planKey, p] of Object.entries(userPlans)) {
        if (!p || (p.status || 'Active') !== 'Active') continue;

        const maxDays = Number(p.days || 1);
        const creditedDays = Number(p.creditedDays || 0);

        if (creditedDays >= maxDays) {
          updates[`userPlans/${lookupKey}/${planKey}/status`] = 'Completed';
          continue;
        }

        const dailyAmt = Number(p.daily || 0);
        if (dailyAmt <= 0) continue;

        addAmount += dailyAmt;
        const nextDays = creditedDays + 1;

        updates[`userPlans/${lookupKey}/${planKey}/creditedDays`] = nextDays;
        updates[`userPlans/${lookupKey}/${planKey}/lastCreditedAt`] = now;

        if (nextDays >= maxDays) {
          updates[`userPlans/${lookupKey}/${planKey}/status`] = 'Completed';
        }
      }

      if (addAmount > 0) {
        updates[`users/${key}/totalIncome`] =
          Number(user.totalIncome || 0) + addAmount;
        creditedUsers++;
        totalAmountPaid += addAmount;
      }
    }

    if (Object.keys(updates).length > 0) {
      await fetch(`${dbUrl}/.json`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
    }

    return res.status(200).json({
      success: true,
      creditedUsers,
      totalAmountPaid,
      time: new Date().toISOString(),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
