import { Injectable, BadRequestException } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager } from 'typeorm';
import { RoomEntity, RoomType } from '../../rooms/entities/room.entity.js';
import {
  RoomBookingEntity,
  RoomBookingStatus,
} from '../../rooms/entities/room-booking.entity.js';
import { RoomSuggestionQueryDto } from '../dto/room-suggestion-query.dto.js';
import { RoomSuggestionItemDto } from '../dto/room-suggestion-item.dto.js';
import { SystemConfigEntity } from '../../administration/entities/system-config.entity.js';

@Injectable()
export class SchedulingService {
  constructor(
    @InjectEntityManager() private readonly entityManager: EntityManager,
  ) {}

  /**
   * Đọc `system_configs.room_booking_buffer_minutes` (Nhóm B, mặc định 15 phút nếu thiếu
   * config/giá trị không hợp lệ). ORDER BY updated_at DESC vì config_key không có unique
   * constraint trên RDS thật (có thể tồn tại nhiều dòng trùng key).
   */
  private async getRoomBookingBufferMs(): Promise<number> {
    const DEFAULT_MINUTES = 15;
    try {
      const config = await this.entityManager
        .getRepository(SystemConfigEntity)
        .findOne({
          where: { configKey: 'room_booking_buffer_minutes' },
          order: { updatedAt: 'DESC' },
        });
      if (!config) return DEFAULT_MINUTES * 60_000;
      const parsed = parseInt(config.configValue ?? '', 10);
      if (isNaN(parsed) || parsed < 0) {
        return DEFAULT_MINUTES * 60_000;
      }
      return parsed * 60_000;
    } catch {
      return DEFAULT_MINUTES * 60_000;
    }
  }

  /**
   * Core method: trả về danh sách phòng họp đề xuất.
   */
  async getRoomSuggestions(dto: RoomSuggestionQueryDto): Promise<{
    data: RoomSuggestionItemDto[];
    totalRoomsFound: number;
  }> {
    this.validateTimeRange(dto.startTime, dto.endTime);

    const startTime = new Date(dto.startTime);
    const endTime = new Date(dto.endTime);
    const attendeeCount = dto.attendeeCount;

    // ──────────────────────────────────────────────
    // Base query: rooms active, đủ capacity, không maintenance/inactive
    // ──────────────────────────────────────────────
    const query = this.entityManager
      .createQueryBuilder(RoomEntity, 'room')
      .where('room.is_active = :isActive', { isActive: true })
      .andWhere('room.deleted_at IS NULL')
      .andWhere('room.capacity >= :attendeeCount', { attendeeCount })
      .andWhere('room.current_status NOT IN (:...excludedStatuses)', {
        excludedStatuses: ['maintenance', 'inactive'],
      });

    // ──────────────────────────────────────────────
    // Optional filters (FR-010, FR-011, FR-012)
    // ──────────────────────────────────────────────
    if (dto.roomType) {
      query.andWhere('room.room_type = :roomType', { roomType: dto.roomType });
    }

    if (dto.siteName) {
      query.andWhere('room.site_name = :siteName', { siteName: dto.siteName });
    }

    if (dto.areaName) {
      query.andWhere('room.area_name = :areaName', { areaName: dto.areaName });
    }

    // Chỉ filter allow_recording khi giá trị là true (FR-012)
    if (dto.allowRecording === true) {
      query.andWhere('room.allow_recording = :allowRecording', {
        allowRecording: true,
      });
    }

    // ──────────────────────────────────────────────
    // Booking overlap exclusion (FR-009, FR-023, FR-023b)
    // Chỉ tính conflict với approved/active — pending của request khác không
    // loại phòng khỏi danh sách gợi ý (Nhóm A, 2026-08-08). Manager là người
    // quyết định duyệt request nào khi nhiều pending trùng phòng/giờ.
    // Buffer tối thiểu bufferMinutes phút giữa 2 booking approved/active liền kề
    // cùng phòng (Nhóm B, 2026-08-08) — back-to-back không còn OK (AC-016).
    // ──────────────────────────────────────────────
    const bufferMs = await this.getRoomBookingBufferMs();
    const bufferedStartTime = new Date(startTime.getTime() - bufferMs);
    const bufferedEndTime = new Date(endTime.getTime() + bufferMs);
    query
      .andWhere((qb) => {
        const subQuery = qb
          .subQuery()
          .select('1')
          .from(RoomBookingEntity, 'booking')
          .where('booking.room_id = room.id')
          .andWhere('booking.reserved_start_time < :bufferedEndTime')
          .andWhere('booking.reserved_end_time > :bufferedStartTime')
          .andWhere('booking.status IN (:...conflictingStatuses)', {
            conflictingStatuses: [
              RoomBookingStatus.APPROVED,
              RoomBookingStatus.ACTIVE,
            ],
          })
          .getQuery();
        return 'NOT EXISTS (' + subQuery + ')';
      })
      .setParameter('bufferedStartTime', bufferedStartTime)
      .setParameter('bufferedEndTime', bufferedEndTime);

    // ──────────────────────────────────────────────
    // Sort: capacity - attendeeCount ASC → room_name ASC → room_code ASC (FR-003, FR-024)
    // ──────────────────────────────────────────────
    query
      .orderBy('room.capacity - :attendeeCount', 'ASC')
      .addOrderBy('room.room_name', 'ASC')
      .addOrderBy('room.room_code', 'ASC');

    // ──────────────────────────────────────────────
    // Execute query
    // ──────────────────────────────────────────────
    const allMatchingRooms = await query.getMany();
    const totalRoomsFound = allMatchingRooms.length;

    // Limit 20 rooms (FR-025)
    const limitedRooms = allMatchingRooms.slice(0, 20);

    // Build response
    const data: RoomSuggestionItemDto[] = limitedRooms.map((room) => {
      const score = this.calculateScore(room.capacity, attendeeCount);

      return {
        roomId: room.id,
        roomCode: room.roomCode,
        roomName: room.roomName,
        capacity: room.capacity,
        score,
        available: true,
      };
    });

    return { data, totalRoomsFound };
  }

  /**
   * Validate thời gian: end > start, duration <= 24h, start không trong quá khứ.
   * (FR-014, FR-015, FR-016)
   */
  private validateTimeRange(startTimeStr: string, endTimeStr: string): void {
    const startTime = new Date(startTimeStr);
    const endTime = new Date(endTimeStr);

    if (Number.isNaN(startTime.getTime()) || Number.isNaN(endTime.getTime())) {
      throw new BadRequestException({
        statusCode: 422,
        message: 'startTime hoặc endTime không đúng định dạng',
        error: { code: 'VALIDATION_ERROR', details: {} },
        timestamp: new Date().toISOString(),
      });
    }

    // startTime không trong quá khứ (FR-016)
    if (startTime <= new Date()) {
      throw new BadRequestException({
        statusCode: 422,
        message: 'startTime không được nằm trong quá khứ',
        error: { code: 'VALIDATION_ERROR', details: {} },
        timestamp: new Date().toISOString(),
      });
    }

    // endTime > startTime và duration <= 24h (FR-015)
    if (endTime <= startTime) {
      throw new BadRequestException({
        statusCode: 422,
        message: 'endTime phải sau startTime',
        error: { code: 'SCHEDULING_DURATION_TOO_LONG', details: {} },
        timestamp: new Date().toISOString(),
      });
    }

    const durationMs = endTime.getTime() - startTime.getTime();
    const maxDurationMs = 24 * 60 * 60 * 1000; // 24h

    if (durationMs > maxDurationMs) {
      throw new BadRequestException({
        statusCode: 422,
        message: 'Thời lượng tìm phòng không được vượt quá 24 giờ.',
        error: { code: 'SCHEDULING_DURATION_TOO_LONG', details: {} },
        timestamp: new Date().toISOString(),
      });
    }
  }

  /**
   * Tính score dựa trên độ vừa vặn sức chứa (FR-003).
   * 100 = capacity khớp attendeeCount, giảm dần khi diff tăng.
   */
  private calculateScore(capacity: number, attendeeCount: number): number {
    const diff = capacity - attendeeCount;
    if (diff === 0) return 100;
    // score giảm dần, tối thiểu 0
    return Math.max(0, Math.round((100 - (diff / capacity) * 100) * 100) / 100);
  }
}
