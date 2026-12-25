export function requestKind(task) {
  if (['real', 'test', 'spam'].includes(task.operator_review?.kind)) return task.operator_review.kind;
  return /^\[TEST\]/i.test(task.task || '') || ['codex_smoke', 'booking_integration'].includes(task.discovery_source) ? 'test' : 'real';
}
export function summarize(tasks, now = Date.now()) {
  const real = tasks.filter(task => requestKind(task) === 'real');
  const sources = new Map(), budgets = new Map(), offers = new Map();
  for (const task of real) {
    const source = task.discovery_source?.trim() || 'unknown';
    sources.set(source, (sources.get(source) || 0) + 1);
    if (Number.isFinite(task.budget?.amount) && /^[A-Z]{3}$/.test(task.budget.currency || '')) {
      const current = budgets.get(task.budget.currency) || { currency: task.budget.currency, count: 0, min: Infinity, max: 0 };
      current.count++; current.min = Math.min(current.min, task.budget.amount); current.max = Math.max(current.max, task.budget.amount); budgets.set(current.currency, current);
    }
    if (Number.isSafeInteger(task.offer?.amount_minor) && task.offer.amount_minor > 0) {
      const current = offers.get(task.offer.currency) || { currency: task.offer.currency, count: 0, total_minor: 0 };
      current.count++; current.total_minor += task.offer.amount_minor; offers.set(current.currency, current);
    }
  }
  return {
    total_records: tasks.length,
    excluded_tests: tasks.filter(task => requestKind(task) === 'test').length,
    excluded_spam: tasks.filter(task => requestKind(task) === 'spam').length,
    requests: real.length,
    requests_last_30_days: real.filter(task => Date.parse(task.created_at) >= now - 30 * 86400000).length,
    qualified: real.filter(task => task.operator_review?.qualification === 'qualified').length,
    unreviewed: real.filter(task => !task.operator_review?.qualification || task.operator_review.qualification === 'unreviewed').length,
    offered: real.filter(task => !!task.offer).length,
    price_interest: real.filter(task => task.customer_feedback?.assessment === 'price_acceptable' && task.customer_feedback.offer_id === task.offer?.id).length,
    changes_requested: real.filter(task => task.customer_feedback?.assessment === 'request_changes' && task.customer_feedback.offer_id === task.offer?.id).length,
    offers_accepted: real.filter(task => !!task.offer_acceptance).length,
    paid: real.filter(task => task.payment?.status === 'paid' && task.payment.environment === 'live').length,
    sources: [...sources].map(([source, count]) => ({ source, count })).sort((a, b) => b.count - a.count),
    budgets: [...budgets.values()], offers: [...offers.values()]
  };
}
