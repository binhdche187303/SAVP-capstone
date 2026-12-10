import { VisitService } from './visit.service.js';
import { VisitPayload } from '../domain/visit-validators.js';

const jpeg = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]).toString('base64')}`;
const poses = ['front', 'left', 'right', 'up', 'down'];
const payload = (): VisitPayload => ({
  visitor: { fullName: 'Khách thử nghiệm', phone: '0912345678', email: 'guest@example.com',
    faceScan: poses.map(pose => ({ pose, photo: jpeg })) },
  hostId: 'host', purpose: 'Làm việc', consent: true,
  scheduledFrom: new Date(Date.now() + 3600000).toISOString(),
  scheduledTo: new Date(Date.now() + 7200000).toISOString(),
});

describe('VisitService five-pose registration', () => {
  const query = jest.fn();
  const transactionQuery = jest.fn();
  const transaction = jest.fn();
  const identity = { resolve: jest.fn() };
  const biometric = { submitScan: jest.fn() };
  let service: VisitService;
  beforeEach(() => {
    jest.clearAllMocks();
    query.mockImplementation((sql: string) => Promise.resolve(sql.includes('AS eligible') ? [{ eligible: false }] : [{ primary_image_file_id: 'front-media' }]));
    transactionQuery.mockResolvedValue([{ id: 'visit' }]);
    transaction.mockImplementation(fn => fn({ query: transactionQuery }));
    identity.resolve.mockResolvedValue({ visitorId: 'visitor', userId: 'shadow-user' });
    biometric.submitScan.mockResolvedValue({ faceProfileId: 'profile', sampleCount: 5 });
    service = new VisitService(
      { query, transaction } as never,
      { get: async () => ({ maxVisitDays: 7, accessBufferMinutes: 0, defaultZoneCodes: [] }) } as never,
      identity as never, { next: async () => 'VS-TEST' } as never, {} as never,
      { visitChanged: jest.fn(), emailVisitor: async () => false, notifyHost: jest.fn() } as never,
      {} as never, { defaultZoneIds: async () => [] } as never, biometric as never,
    );
    jest.spyOn(service, 'findActiveHost').mockResolvedValue({ id: 'host', department_id: null });
    jest.spyOn(service, 'getView').mockResolvedValue({ id: 'visit', code: 'VS-TEST', visitor: { fullName: 'Khách', email: '' } } as never);
  });

  it('uses the shared five-photo enrollment and stores its primary media on the pending visit', async () => {
    await service.create('online', payload(), null);
    expect(biometric.submitScan).toHaveBeenCalledWith('shadow-user', expect.any(Array), poses, true,
      expect.objectContaining({ source: 'visitor_scan', initialStatus: 'revoked', allowReplaceActive: true }));
    expect(biometric.submitScan.mock.calls[0][1]).toHaveLength(5);
    const insert = transactionQuery.mock.calls.find(([sql]: [string]) => sql.includes('INSERT INTO visitor_visits'));
    expect(insert?.[1][3]).toBe('pending_approval');
    expect(insert?.[1][14]).toBe('front-media');
  });

  it('rejects an online registration with only one photo before creating an identity', async () => {
    const request = payload();
    request.visitor = { ...request.visitor, faceScan: undefined, photo: jpeg };
    await expect(service.create('online', request, null)).rejects.toThrow('Vui lòng quét đủ 5 góc');
    expect(identity.resolve).not.toHaveBeenCalled();
  });

  it('rejects missing consent without storing photos', async () => {
    await expect(service.create('online', { ...payload(), consent: false }, null)).rejects.toThrow('Cần đồng ý');
    expect(identity.resolve).not.toHaveBeenCalled();
    expect(biometric.submitScan).not.toHaveBeenCalled();
  });

  it('reuses an existing verified face profile without another enrollment', async () => {
    const request = payload();
    request.visitor = { ...request.visitor, faceScan: undefined, reuseFaceProfile: true };
    await service.create('online', request, null);
    expect(biometric.submitScan).not.toHaveBeenCalled();
    expect(transaction).toHaveBeenCalled();
  });

  it('does not write a visit if shared enrollment fails', async () => {
    biometric.submitScan.mockRejectedValue(new Error('storage failed'));
    await expect(service.create('online', payload(), null)).rejects.toThrow('storage failed');
    expect(transaction).not.toHaveBeenCalled();
  });
});
