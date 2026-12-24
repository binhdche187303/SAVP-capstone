/**
 * Nhớ kết quả đọc trong ít giây, để nhiều người cùng mở một trang tự làm mới (hoặc lật trang liên
 * tục) không bắt DB quét lại cùng một khoảng dữ liệu. Các lần hỏi cùng lúc dùng chung một lần tải.
 */
export class ShortCache<T> {
  private readonly items = new Map<string, { until: number; value: Promise<T> }>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxItems = 30,
  ) {}

  get(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.items.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
    const value = load();
    this.items.delete(key);
    this.items.set(key, { until: Date.now() + this.ttlMs, value });
    value.catch(() => {
      if (this.items.get(key)?.value === value) this.items.delete(key);
    });
    while (this.items.size > this.maxItems) {
      this.items.delete(this.items.keys().next().value as string);
    }
    return value;
  }
}
