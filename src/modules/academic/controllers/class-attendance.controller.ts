import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../auth/decorators/current-user.decorator.js';
import { ClassAttendanceService } from '../services/class-attendance.service.js';

@Controller('class-attendance')
@UseGuards(JwtAuthGuard)
export class ClassAttendanceController {
  constructor(private readonly service: ClassAttendanceService) {}

  @Get('settings')
  async getSettings(
    @Query('classId') classId?: string,
    @Query('administrativeClass') administrativeClass?: string,
  ) {
    const data = await this.service.getSettings(classId, administrativeClass);
    return {
      success: true,
      message: 'Class attendance settings retrieved successfully',
      data,
    };
  }

  @Patch('settings')
  async updateSettings(
    @CurrentUser() user: { userId: string },
    @Body()
    body: {
      classStartTime?: string | null;
      lateThresholdMinutes?: number | null;
      autoScanIntervalSeconds?: number | null;
      absenceWarningPercent?: number;
      classId?: string;
      administrativeClass?: string;
    },
  ) {
    const data = await this.service.updateSettings(user.userId, body);
    return {
      success: true,
      message: 'Class attendance settings updated successfully',
      data,
    };
  }

  @Get('classes')
  async listClasses(@CurrentUser() user: { userId: string }, @Query('date') date?: string, @Query('source') source?: string) {
    const data = await this.service.listClasses(user.userId, date, source);
    return {
      success: true,
      message: 'Class attendance classes retrieved successfully',
      data,
    };
  }

  /** Lịch buổi học thật (class_sessions) theo khoảng ngày: ?from=yyyy-MM-dd&to=yyyy-MM-dd (tối đa 62 ngày). */
  @Get('sessions')
  async listSessions(
    @CurrentUser() user: { userId: string },
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const data = await this.service.listSessions(user.userId, from, to);
    return {
      success: true,
      message: 'Class sessions retrieved successfully',
      data,
    };
  }

  @Get('classes/:classId/rows')
  async getRows(
    @CurrentUser() user: { userId: string },
    @Param('classId') classId: string,
    @Query('date') date?: string,
  ) {
    const data = await this.service.getRows(user.userId, classId, date);
    return {
      success: true,
      message: 'Class attendance rows retrieved successfully',
      data,
    };
  }

  @Get('classes/:classId/report')
  async getClassStudentReport(
    @CurrentUser() user: { userId: string },
    @Param('classId') classId: string,
    @Query('mode') mode?: string,
    @Query('anchorDate') anchorDate?: string,
    @Query('semester') semester?: string,
    @Query('administrativeClass') administrativeClass?: string,
  ) {
    const data = await this.service.getClassStudentReport(
      user.userId,
      classId,
      { mode, anchorDate, semester, administrativeClass },
    );
    return {
      success: true,
      message: 'Class student attendance report retrieved successfully',
      data,
    };
  }

  @Get('classes/:classId/summary')
  async getSummary(
    @CurrentUser() user: { userId: string },
    @Param('classId') classId: string,
    @Query('date') date?: string,
  ) {
    const data = await this.service.getSummary(user.userId, classId, date);
    return {
      success: true,
      message: 'Class attendance summary retrieved successfully',
      data,
    };
  }

  @Get('classes/:classId/events')
  async getEvents(
    @CurrentUser() user: { userId: string },
    @Param('classId') classId: string,
    @Query('date') date?: string,
  ) {
    const data = await this.service.getEvents(user.userId, classId, date);
    return {
      success: true,
      message: 'Class attendance events retrieved successfully',
      data,
    };
  }

  @Post('scan')
  async scan(
    @CurrentUser() user: { userId: string },
    @Body()
    body: {
      classId?: string;
      administrativeClass?: string;
      direction?: 'in' | 'out' | 'enter' | 'leave';
      snapshotImageBase64?: string;
      zoneId?: string;
      cameraGroupId?: string;
      cameraId?: string;
    },
  ): Promise<any> {
    const result = await this.service.scan(user.userId, body);
    return {
      success: result.success,
      message: result.data?.message ?? 'Class attendance scan processed',
      data: result.data ?? result,
    };
  }

  @Post('manual')
  async updateManual(
    @CurrentUser() user: { userId: string },
    @Body()
    body: {
      classId?: string;
      studentId?: string;
      date?: string;
      status?: 'on_time' | 'late' | 'absent' | 'left';
      checkInAt?: string | null;
      checkOutAt?: string | null;
      reason?: string;
      zoneId?: string;
      cameraGroupId?: string;
      cameraId?: string;
      evidenceImage?: string;
    },
  ): Promise<any> {
    const data = await this.service.updateManual(user.userId, body);
    return { success: true, message: data.message, data };
  }

  @Get('student/me')
  async getMyReport(
    @CurrentUser() user: { userId: string },
    @Query('mode') mode?: string,
    @Query('anchorDate') anchorDate?: string,
    @Query('subjectCode') subjectCode?: string,
  ) {
    const data = await this.service.getStudentReport(user.userId, {
      mode,
      anchorDate,
      subjectCode,
    });
    return {
      success: true,
      message: 'Student class attendance report retrieved successfully',
      data,
    };
  }

  @Get('student/report')
  async getStudentReport(
    @CurrentUser() user: { userId: string },
    @Query('studentId') studentId?: string,
    @Query('mode') mode?: string,
    @Query('anchorDate') anchorDate?: string,
    @Query('subjectCode') subjectCode?: string,
  ) {
    const data = await this.service.getStudentReport(user.userId, {
      studentId,
      mode,
      anchorDate,
      subjectCode,
    });
    return {
      success: true,
      message: 'Student class attendance report retrieved successfully',
      data,
    };
  }

  @Get('report')
  async getTeacherReport(
    @CurrentUser() user: { userId: string },
    @Query('classId') classId?: string,
    @Query('semester') semester?: string | string[],
    @Query('mode') mode?: string,
    @Query('anchorDate') anchorDate?: string,
    @Query('subjectCode') subjectCode?: string | string[],
    @Query('administrativeClass') administrativeClass?: string | string[],
    @Query('source') source?: string,
    @Query('include') include?: string,
  ) {
    const data = await this.service.getTeacherReport(user.userId, {
      classId,
      semester,
      mode,
      anchorDate,
      subjectCode,
      administrativeClass,
      source,
      include,
    });
    return {
      success: true,
      message: 'Teacher class attendance report retrieved successfully',
      data,
    };
  }

  @Get('warnings')
  async getAbsenceWarnings(
    @CurrentUser() user: { userId: string },
    @Query('classId') classId?: string,
    @Query('semester') semester?: string | string[],
    @Query('subjectCode') subjectCode?: string | string[],
    @Query('administrativeClass') administrativeClass?: string | string[],
  ) {
    const data = await this.service.getAbsenceWarnings(user.userId, {
      classId,
      semester,
      subjectCode,
      administrativeClass,
    });
    return {
      success: true,
      message: 'Class absence warnings retrieved successfully',
      data,
    };
  }

  @Get('export.csv')
  async exportSemesterCsv(
    @CurrentUser() user: { userId: string },
    @Query('classId') classId: string | undefined,
    @Query('semester') semester: string | undefined,
    @Query('subjectCode') subjectCode: string | undefined,
    @Query('administrativeClass') administrativeClass: string | undefined,
    @Query('mode') mode: string | undefined,
    @Query('anchorDate') anchorDate: string | undefined,
    @Res() res: any,
    @Query('source') source?: string,
  ) {
    const result = await this.service.exportSemesterCsv(user.userId, {
      classId,
      semester,
      subjectCode,
      administrativeClass,
      source,
      mode,
      anchorDate,
    });
    res.setHeader('Content-Type', 'application/octet-stream; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${result.filename}"`,
    );
    res.send(Buffer.from(`\uFEFF${result.csv}`, 'utf8'));
  }

  @Get('stats')
  async getStats(@CurrentUser() user: { userId: string }) {
    const data = await this.service.getStats(user.userId);
    return {
      success: true,
      message: 'Class attendance stats retrieved successfully',
      data,
    };
  }
}
