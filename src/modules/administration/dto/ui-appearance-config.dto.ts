import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export interface UiAppearanceConfig {
  branding: {
    systemName: string;
    tagline: string;
    organizationName: string;
    logoUrl: string;
    faviconUrl: string;
  };
  header: {
    showLanguageSwitcher: boolean;
    showNotifications: boolean;
    showRoleLabel: boolean;
    sidebarDefaultCollapsed: boolean;
  };
  footer: {
    enabled: boolean;
    copyrightText: string;
    supportEmail: string;
    supportPhone: string;
    guideUrl: string;
    privacyPolicyUrl: string;
  };
  login: {
    bannerUrl: string;
    welcomeTitle: string;
    welcomeSubtitle: string;
  };
}

export const DEFAULT_UI_APPEARANCE_CONFIG: UiAppearanceConfig = {
  branding: {
    systemName: 'VISMA IVA',
    tagline: 'Hệ thống nhận diện thông minh',
    organizationName: 'Trường Đại học Kinh tế - Luật',
    logoUrl: '',
    faviconUrl: '',
  },
  header: {
    showLanguageSwitcher: true,
    showNotifications: true,
    showRoleLabel: true,
    sidebarDefaultCollapsed: false,
  },
  footer: {
    enabled: true,
    copyrightText: '© 2026 VISMA IVA – Trường Đại học Kinh tế - Luật',
    supportEmail: '',
    supportPhone: '',
    guideUrl: '',
    privacyPolicyUrl: '',
  },
  login: {
    bannerUrl: '',
    welcomeTitle: 'Hệ thống nhận diện thông minh',
    welcomeSubtitle:
      'Quản lý lịch họp, điểm danh khuôn mặt và giám sát an ninh khuôn viên.',
  },
};

export class UpdateUiBrandingDto {
  @IsOptional() @IsString() @MaxLength(80) systemName?: string;
  @IsOptional() @IsString() @MaxLength(160) tagline?: string;
  @IsOptional() @IsString() @MaxLength(160) organizationName?: string;
  /** Cho phép URL hoặc data:image/* base64 (tối đa ~600KB). */
  @IsOptional() @IsString() @MaxLength(800_000) logoUrl?: string;
  @IsOptional() @IsString() @MaxLength(400_000) faviconUrl?: string;
}

export class UpdateUiHeaderDto {
  @IsOptional() @IsBoolean() showLanguageSwitcher?: boolean;
  @IsOptional() @IsBoolean() showNotifications?: boolean;
  @IsOptional() @IsBoolean() showRoleLabel?: boolean;
  @IsOptional() @IsBoolean() sidebarDefaultCollapsed?: boolean;
}

export class UpdateUiFooterDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsString() @MaxLength(200) copyrightText?: string;
  @IsOptional() @IsString() @MaxLength(120) supportEmail?: string;
  @IsOptional() @IsString() @MaxLength(40) supportPhone?: string;
  @IsOptional() @IsString() @MaxLength(500) guideUrl?: string;
  @IsOptional() @IsString() @MaxLength(500) privacyPolicyUrl?: string;
}

export class UpdateUiLoginDto {
  /** Cho phép URL hoặc data:image/* base64 (tối đa ~1.2MB). */
  @IsOptional() @IsString() @MaxLength(1_600_000) bannerUrl?: string;
  @IsOptional() @IsString() @MaxLength(160) welcomeTitle?: string;
  @IsOptional() @IsString() @MaxLength(300) welcomeSubtitle?: string;
}

export class UpdateUiAppearanceConfigDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateUiBrandingDto)
  branding?: UpdateUiBrandingDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateUiHeaderDto)
  header?: UpdateUiHeaderDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateUiFooterDto)
  footer?: UpdateUiFooterDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateUiLoginDto)
  login?: UpdateUiLoginDto;
}
