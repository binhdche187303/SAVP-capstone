/** Một lượt camera nhận diện khuôn mặt trong khu vực. */
export interface TimelineEventDto {
  eventTime: string;
  eventType: 'appear';
  userId: string | null;
  /** Không nhận ra danh tính. */
  isStranger: boolean;
}

export interface ZoneTimelineResponseDto {
  /** Các lượt gần nhất (theo bộ lọc), xếp cũ → mới. */
  events: TimelineEventDto[];
  /** Số cho các nút lọc, tính cả khoảng (không áp `status`): all = matched + stranger. */
  statusCounts: { all: number; matched: number; stranger: number };
  /** Số liệu theo bộ lọc; hourly luôn đủ 24 phần tử, index = giờ VN 0..23. */
  summary: {
    total: number;
    hourly: Array<{ hour: number; appear: number }>;
  };
}
