import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { VpdtPublicApiGuard } from './vpdt-public-api.guard.js';
import { VpdtPublicService } from './vpdt-public.service.js';

/** Cổng JSON cho VPĐT xem kết quả điểm danh (system-to-system, X-API-Key). */
@ApiTags('VPDT Public')
@ApiHeader({ name: 'X-API-Key', required: true })
@UseGuards(VpdtPublicApiGuard)
@Controller('public/vpdt')
export class VpdtPublicController {
  constructor(private readonly svc: VpdtPublicService) {}

  @Get('events/:eventId/attendance')
  @ApiOperation({ summary: 'Kết quả điểm danh 1 lịch theo EventId VPĐT' })
  event(@Param('eventId') eventId: string) {
    return this.svc.eventAttendance(eventId);
  }

  @Get('attendance')
  @ApiOperation({ summary: 'Tóm tắt điểm danh các lịch VPĐT trong khoảng ngày' })
  range(@Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.rangeAttendance(from, to);
  }
}
