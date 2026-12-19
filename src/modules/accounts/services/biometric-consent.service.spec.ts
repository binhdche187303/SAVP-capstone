import { BiometricConsentService } from './biometric-consent.service';
import { BIOMETRIC_TERMS_VERSION } from '../../../common/constants/biometric-consent.constants';

const build = (state: { profiles: number; last?: { action: string; terms_version: string }; roles?: string[] }) => {
  const query = jest.fn(async (sql: string) => {
    if (sql.includes('count(*)::int AS n FROM face_profiles')) return [{ n: state.profiles }];
    if (sql.includes('FROM biometric_consents') && sql.includes('LIMIT 1')) return state.last ? [{ ...state.last, created_at: new Date() }] : [];
    if (sql.includes('SELECT r.role_code')) return (state.roles ?? ['EMPLOYEE']).map((role_code) => ({ role_code }));
    if (sql.startsWith('UPDATE face_profiles SET deleted_at')) return [[{ id: 'fp1' }, { id: 'fp2' }], 2];
    return [];
  });
  const ds = { query, transaction: jest.fn(async (fn: (m: unknown) => unknown) => fn({ query })), manager: { query } };
  const purge = { purgeFaceProfile: jest.fn(async (id: string) => ({ faceProfileId: id, status: 'done', deletedFiles: 3 })) };
  const hook = { notifyChanged: jest.fn() };
  return { svc: new BiometricConsentService(ds as never, purge as never, hook as never), query, purge, hook };
};

describe('BiometricConsentService (ISO F14)', () => {
  it('có dữ liệu khuôn mặt nhưng chưa tự đồng ý → phải xác nhận', async () => {
    expect((await build({ profiles: 1 }).svc.getStatus('u')).confirmationRequired).toBe(true);
    expect((await build({ profiles: 1, last: { action: 'granted', terms_version: 'cu' } }).svc.getStatus('u')).confirmationRequired).toBe(true);
    expect((await build({ profiles: 1, last: { action: 'granted', terms_version: BIOMETRIC_TERMS_VERSION } }).svc.getStatus('u')).confirmationRequired).toBe(false);
    expect((await build({ profiles: 0 }).svc.getStatus('u')).confirmationRequired).toBe(false);
    expect((await build({ profiles: 1, roles: ['SYSTEM_ADMIN'] }).svc.getStatus('u')).confirmationRequired).toBe(false);
  });

  it('đồng ý phải đúng phiên bản điều khoản hiện hành', async () => {
    const { svc, query } = build({ profiles: 1 });
    await expect(svc.grant('u', 'cu', {})).rejects.toMatchObject({ response: { code: 'BIOMETRIC_TERMS_OUTDATED' } });
    await svc.grant('u', BIOMETRIC_TERMS_VERSION, { ipAddress: '1.1.1.1' });
    expect(query.mock.calls.some(([s, p]) => String(s).includes("'granted'") && (p as unknown[])[2] === 'self_confirm')).toBe(true);
  });

  it('rút đồng ý: xoá mọi hồ sơ qua luồng F06 và gỡ khỏi thiết bị', async () => {
    const { svc, purge, hook } = build({ profiles: 2 });
    const r = await svc.withdraw('u', {});
    expect(purge.purgeFaceProfile.mock.calls.map((c) => c[0])).toEqual(['fp1', 'fp2']);
    expect(r).toMatchObject({ removedProfiles: 2, purgedProfiles: 2, deletedFiles: 6 });
    expect(hook.notifyChanged).toHaveBeenCalledWith('u');
  });
});
