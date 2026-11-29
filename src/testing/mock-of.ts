export function mockOf<T extends object>() {
  return <I extends Partial<T>>(implementation: I): I & T => implementation as I & T;
}
