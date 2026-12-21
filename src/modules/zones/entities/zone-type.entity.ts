import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** Loại khu vực (danh mục quản lý được). Xem migration 20261222000003-CreateZoneTypes. */
@Entity('zone_types')
export class ZoneTypeEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'type_code', type: 'varchar', length: 30 })
  typeCode: string;

  @Column({ name: 'type_name', type: 'varchar', length: 100 })
  typeName: string;

  /** Loại hệ thống mà loại này "hoạt động như" — giá trị lưu vào zones.zone_type. */
  @Column({ name: 'behavior', type: 'varchar', length: 30 })
  behavior: string;

  @Column({ name: 'is_system', type: 'boolean', default: false })
  isSystem: boolean;

  @Column({ name: 'sort_order', type: 'integer', default: 100 })
  sortOrder: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
