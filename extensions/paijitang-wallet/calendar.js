export function dayAt(time = Date.now()) {
  return new Date(time + 8 * 3600000).toISOString().slice(0, 10);
}
export function shiftDay(day, by) {
  return new Date(Date.parse(day) + by * 86400000).toISOString().slice(0, 10);
}
export function dueDay(time = Date.now()) {
  const today = dayAt(time);
  return shiftDay(today, time < Date.parse(today + 'T08:00:00+08:00') ? -2 : -1);
}
export function nextAlarm(time = Date.now()) {
  const eight = Date.parse(dayAt(time) + 'T08:00:00+08:00');
  return eight > time ? eight : eight + 86400000;
}
export function key(company, type, day) {
  return JSON.stringify([company, type, day]);
}
