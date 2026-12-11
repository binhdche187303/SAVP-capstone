import { MeetingHistoryItemDto } from './meeting-history-item.dto.js';

export class MeetingHistoryResponseDto {
  items: MeetingHistoryItemDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  rooms?: Array<{ id: string; roomName: string }>;

  constructor(data: MeetingHistoryResponseDto) {
    this.items = data.items;
    this.total = data.total;
    this.page = data.page;
    this.limit = data.limit;
    this.totalPages = data.totalPages;
    if (data.rooms) this.rooms = data.rooms;
  }
}
