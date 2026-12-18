/** Unique id for a new editor object. */
export const uid = () => crypto.randomUUID?.() || Math.random().toString(36).slice(2);
