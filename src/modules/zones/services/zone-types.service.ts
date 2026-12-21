import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { ZoneTypeEntity } from '../entities/zone-type.entity.js';
import type { CreateZoneTypeDto, UpdateZoneTypeDto } from '../dto/zone-type.dto.js';

export interface ZoneTypeResponse {
  id: string;
  type_code: string;
  type_name: string;
  behavior: string;
  is_system: boolean;
  sort_order: number;
  zone_count: number;
}

/**
 * Danh mục loại khu vực. 5 loại hệ thống không xoá / không đổi mã / không đổi hành vi (nghiệp vụ dựa
 * vào mã). Loại tự thêm: xoá được khi không còn khu vực nào dùng; đổi "hoạt động như" thì cập nhật
 * luôn zone_type của các khu vực đang dùng loại đó.
 */
@Injectable()
export class ZoneTypesService {
  constructor(
    @InjectRepository(ZoneTypeEntity)
    private readonly repo: Repository<ZoneTypeEntity>,
    private readonly dataSource: DataSource,
  ) {}

  async list(): Promise<ZoneTypeResponse[]> {
    const rows: Array<ZoneTypeResponse & { zone_count: string }> = await this.dataSource.query(
      `SELECT t.id, t.type_code, t.type_name, t.behavior, t.is_system, t.sort_order,
              (SELECT COUNT(*) FROM zones z
                WHERE z.deleted_at IS NULL
                  AND (z.zone_category = t.type_code
                       OR (t.is_system AND z.zone_category IS NULL AND z.zone_type = t.type_code)))::text AS zone_count
         FROM zone_types t
        ORDER BY t.sort_order, t.type_name`,
    );
    return rows.map((r) => ({ ...r, zone_count: Number(r.zone_count) }));
  }

  async create(dto: CreateZoneTypeDto): Promise<ZoneTypeResponse> {
    const code = dto.type_code.trim().toLowerCase();
    if (await this.repo.findOne({ where: { typeCode: code } })) {
      throw new ConflictException({ code: 'ZONE_TYPE_CODE_EXISTS', message: 'Mã loại khu vực đã tồn tại' });
    }
    await this.repo.save(
      this.repo.create({
        typeCode: code,
        typeName: dto.type_name.trim(),
        behavior: dto.behavior,
        isSystem: false,
        sortOrder: dto.sort_order ?? 100,
      }),
    );
    return this.findOrFail(code);
  }

  async update(id: string, dto: UpdateZoneTypeDto): Promise<ZoneTypeResponse> {
    const entity = await this.repo.findOne({ where: { id } });
    if (!entity) throw new NotFoundException({ code: 'ZONE_TYPE_NOT_FOUND', message: 'Không tìm thấy loại khu vực' });
    if (entity.isSystem && dto.behavior !== undefined && dto.behavior !== entity.behavior) {
      throw new BadRequestException({
        code: 'ZONE_TYPE_SYSTEM',
        message: 'Loại khu vực hệ thống không đổi được cách hoạt động',
      });
    }
    if (dto.type_name !== undefined) entity.typeName = dto.type_name.trim();
    if (dto.sort_order !== undefined) entity.sortOrder = dto.sort_order;
    const behaviorChanged = dto.behavior !== undefined && dto.behavior !== entity.behavior;
    if (behaviorChanged) entity.behavior = dto.behavior!;
    await this.dataSource.transaction(async (m) => {
      await m.save(ZoneTypeEntity, entity);
      if (behaviorChanged) {
        await m.query(
          `UPDATE zones SET zone_type = $2, updated_at = now() WHERE zone_category = $1 AND deleted_at IS NULL`,
          [entity.typeCode, entity.behavior],
        );
      }
    });
    return this.findOrFail(entity.typeCode);
  }

  async remove(id: string): Promise<void> {
    const entity = await this.repo.findOne({ where: { id } });
    if (!entity) throw new NotFoundException({ code: 'ZONE_TYPE_NOT_FOUND', message: 'Không tìm thấy loại khu vực' });
    if (entity.isSystem) {
      throw new BadRequestException({ code: 'ZONE_TYPE_SYSTEM', message: 'Không xoá được loại khu vực hệ thống' });
    }
    const used: Array<{ n: string }> = await this.dataSource.query(
      `SELECT COUNT(*)::text AS n FROM zones WHERE zone_category = $1 AND deleted_at IS NULL`,
      [entity.typeCode],
    );
    if (Number(used[0]?.n ?? 0) > 0) {
      throw new ConflictException({
        code: 'ZONE_TYPE_IN_USE',
        message: `Còn ${used[0].n} khu vực đang dùng loại này, hãy đổi loại các khu vực đó trước khi xoá`,
      });
    }
    await this.repo.delete({ id });
  }

  private async findOrFail(code: string): Promise<ZoneTypeResponse> {
    const found = (await this.list()).find((t) => t.type_code === code);
    if (!found) throw new NotFoundException({ code: 'ZONE_TYPE_NOT_FOUND', message: 'Không tìm thấy loại khu vực' });
    return found;
  }
}
