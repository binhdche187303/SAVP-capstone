import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { returnedRows } from '../../../common/utils/pg-result.util.js';
import {
  DEFAULT_UI_APPEARANCE_CONFIG,
  type UiAppearanceConfig,
  type UpdateUiAppearanceConfigDto,
} from '../dto/ui-appearance-config.dto.js';

export const UI_APPEARANCE_CONFIG_KEY = 'ui.appearance_config';

const SAFE_URL_RE = /^(https?:\/\/|\/|data:image\/(png|jpeg|jpg|webp|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,)/i;

function assertSafeUrl(value: string | undefined, fieldLabel: string): void {
  if (!value) return;
  const trimmed = value.trim();
  if (!trimmed) return;
  if (!SAFE_URL_RE.test(trimmed)) {
    throw new BadRequestException({
      code: 'INVALID_UI_URL',
      message: `${fieldLabel} phải là đường dẫn http(s), đường dẫn tương đối (/...) hoặc ảnh tải lên hợp lệ.`,
    });
  }
}

function mergeConfig(raw: unknown): UiAppearanceConfig {
  const src =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Partial<UiAppearanceConfig>)
      : {};
  return {
    branding: {
      ...DEFAULT_UI_APPEARANCE_CONFIG.branding,
      ...(src.branding ?? {}),
    },
    header: {
      ...DEFAULT_UI_APPEARANCE_CONFIG.header,
      ...(src.header ?? {}),
    },
    footer: {
      ...DEFAULT_UI_APPEARANCE_CONFIG.footer,
      ...(src.footer ?? {}),
    },
    login: {
      ...DEFAULT_UI_APPEARANCE_CONFIG.login,
      ...(src.login ?? {}),
    },
  };
}

/**
 * UiAppearanceConfigService — lưu/đọc cấu hình giao diện (Branding, Header, Footer, Login)
 * trong `system_configs` dưới khóa `ui.appearance_config` (không cần migration).
 */
@Injectable()
export class UiAppearanceConfigService {
  constructor(private readonly dataSource: DataSource) {}

  async get(): Promise<UiAppearanceConfig> {
    const rows: Array<{ config_json: unknown }> = await this.dataSource.query(
      `SELECT config_json FROM system_configs
        WHERE config_key = $1 AND is_active = true
        LIMIT 1`,
      [UI_APPEARANCE_CONFIG_KEY],
    );
    return mergeConfig(rows[0]?.config_json);
  }

  async update(
    dto: UpdateUiAppearanceConfigDto,
    actorId: string,
  ): Promise<UiAppearanceConfig> {
    assertSafeUrl(dto.branding?.logoUrl, 'Logo chính');
    assertSafeUrl(dto.branding?.faviconUrl, 'Favicon');
    assertSafeUrl(dto.footer?.guideUrl, 'Đường dẫn Hướng dẫn sử dụng');
    assertSafeUrl(dto.footer?.privacyPolicyUrl, 'Đường dẫn Chính sách bảo mật');
    assertSafeUrl(dto.login?.bannerUrl, 'Ảnh nền trang đăng nhập');

    const current = await this.get();
    const next: UiAppearanceConfig = {
      branding: {
        ...current.branding,
        ...(dto.branding?.systemName !== undefined && {
          systemName: dto.branding.systemName.trim() || DEFAULT_UI_APPEARANCE_CONFIG.branding.systemName,
        }),
        ...(dto.branding?.tagline !== undefined && {
          tagline: dto.branding.tagline.trim(),
        }),
        ...(dto.branding?.organizationName !== undefined && {
          organizationName: dto.branding.organizationName.trim(),
        }),
        ...(dto.branding?.logoUrl !== undefined && {
          logoUrl: dto.branding.logoUrl.trim(),
        }),
        ...(dto.branding?.faviconUrl !== undefined && {
          faviconUrl: dto.branding.faviconUrl.trim(),
        }),
      },
      header: {
        ...current.header,
        ...(dto.header ?? {}),
      },
      footer: {
        ...current.footer,
        ...(dto.footer?.enabled !== undefined && { enabled: dto.footer.enabled }),
        ...(dto.footer?.copyrightText !== undefined && {
          copyrightText: dto.footer.copyrightText.trim(),
        }),
        ...(dto.footer?.supportEmail !== undefined && {
          supportEmail: dto.footer.supportEmail.trim(),
        }),
        ...(dto.footer?.supportPhone !== undefined && {
          supportPhone: dto.footer.supportPhone.trim(),
        }),
        ...(dto.footer?.guideUrl !== undefined && {
          guideUrl: dto.footer.guideUrl.trim(),
        }),
        ...(dto.footer?.privacyPolicyUrl !== undefined && {
          privacyPolicyUrl: dto.footer.privacyPolicyUrl.trim(),
        }),
      },
      login: {
        ...current.login,
        ...(dto.login?.bannerUrl !== undefined && {
          bannerUrl: dto.login.bannerUrl.trim(),
        }),
        ...(dto.login?.welcomeTitle !== undefined && {
          welcomeTitle: dto.login.welcomeTitle.trim(),
        }),
        ...(dto.login?.welcomeSubtitle !== undefined && {
          welcomeSubtitle: dto.login.welcomeSubtitle.trim(),
        }),
      },
    };

    await this.upsert(next, actorId);
    return next;
  }

  async reset(actorId: string): Promise<UiAppearanceConfig> {
    const next = mergeConfig(DEFAULT_UI_APPEARANCE_CONFIG);
    await this.upsert(next, actorId);
    return next;
  }

  private async upsert(
    value: UiAppearanceConfig,
    actorId: string,
  ): Promise<void> {
    const updated = returnedRows<{ id: string }>(await this.dataSource.query(
      `UPDATE system_configs
          SET config_json = $2::jsonb,
              version_no = version_no + 1,
              is_active = true,
              updated_by = $3,
              updated_at = NOW()
        WHERE config_key = $1
        RETURNING id`,
      [UI_APPEARANCE_CONFIG_KEY, JSON.stringify(value), actorId],
    ));
    if (!updated.length) {
      await this.dataSource.query(
        `INSERT INTO system_configs
           (config_key, config_json, value_type, config_group, description, version_no, is_sensitive, is_active, updated_by)
         VALUES ($1, $2::jsonb, 'json', 'ui', 'Cấu hình giao diện (Branding, Header, Footer, Login)', 1, false, true, $3)`,
        [UI_APPEARANCE_CONFIG_KEY, JSON.stringify(value), actorId],
      );
    }
  }
}
