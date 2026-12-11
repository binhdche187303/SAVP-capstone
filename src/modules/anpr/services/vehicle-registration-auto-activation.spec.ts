import { AutoActivateInitialVehicleRegistrations20261211000005 } from '../../../database/migrations/20261211000005-AutoActivateInitialVehicleRegistrations';

describe('Auto activate initial vehicle registrations migration', () => {
  it('only activates pending, non-deleted registrations and queues HGVision sync', async () => {
    const query = jest.fn();
    await new AutoActivateInitialVehicleRegistrations20261211000005().up({ query } as any);
    expect(query).toHaveBeenCalledTimes(1);
    const sql = query.mock.calls[0][0];
    expect(sql).toContain("status = 'active'");
    expect(sql).toContain("WHERE status = 'pending' AND deleted_at IS NULL");
    expect(sql).toContain("hgvision_sync_status = 'pending'");
    expect(sql).not.toContain('vehicle_change_requests');
  });
  it('does not revoke approvals when reverting code', async () => {
    const query = jest.fn();
    await new AutoActivateInitialVehicleRegistrations20261211000005().down({ query } as any);
    expect(query).not.toHaveBeenCalled();
  });
});
