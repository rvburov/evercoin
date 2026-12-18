// Период запуска плюс запас на выполнение и повтор задания.
export const queueMinutes = {
  repeats: 5,
  interest: 5,
  notify: 6,
  rates: 75,
  cleanup: 75,
  "sms-recovery": 17,
};
export type QueueName = keyof typeof queueMinutes;
export const queues = Object.keys(queueMinutes) as QueueName[];

export function lateQueues(
  started: number,
  success: Partial<Record<QueueName, number>>,
  waiting: Partial<Record<QueueName, number>>,
  now = Date.now(),
) {
  return queues.filter((name) => {
    const limit = queueMinutes[name] * 60;
    return now - (success[name] ?? started) > limit * 1000 || (waiting[name] ?? 0) > limit;
  });
}
