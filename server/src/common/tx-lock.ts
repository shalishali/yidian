/** better-sqlite3 只有一个连接：并发 BEGIN 会报 'cannot start a transaction within a transaction'。
 *  所有显式事务共用此进程内队列；事务体不得再次调用带锁事务，避免自锁。 */
let tail: Promise<void> = Promise.resolve();
export async function withDbTransaction<T>(work: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const next = new Promise<void>((resolve) => { release = resolve; });
  const prev = tail;
  tail = next;
  await prev;
  try { return await work(); } finally { release(); }
}
