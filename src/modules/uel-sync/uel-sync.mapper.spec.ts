import {
  codeListOf,
  lecturerNamesOf,
  cohortOfClass,
  eachDate,
  isCohortInScope,
  emailOf,
  fullNameOf,
  roomNameOf,
  semesterCodeOf,
  semesterNameOf,
  sessionTimesFromClock,
  sessionTimesFromStart,
  sessionTimesOf,
  staffRoleOf,
  isUnitHeadTitle,
  isActingUnitHeadTitle,
  isGuardStaffType,
  leadershipTitleOf,
  unitHeadRank,
  isSubUnitName,
  toIsoDate,
  toUelDate,
} from './uel-sync.mapper';

describe('uel-sync.mapper', () => {
  it('fullNameOf ghép họ + tên, fallback mã', () => {
    expect(fullNameOf(' Nguyễn Văn ', 'An', 'NS1')).toBe('Nguyễn Văn An');
    expect(fullNameOf(null, '  ', 'NS1')).toBe('NS1');
  });

  it('emailOf giữ email hợp lệ, sinh email nội bộ khi thiếu/sai', () => {
    expect(emailOf(' AnNV@UEL.edu.vn ', 'NS1')).toBe('annv@uel.edu.vn');
    expect(emailOf(null, 'K224111')).toBe('k224111@no-email.uel.local');
    expect(emailOf('khong-hop-le', 'K1')).toBe('k1@no-email.uel.local');
  });

  it('staffRoleOf nhận diện giảng viên (có/không dấu)', () => {
    expect(staffRoleOf('Giảng viên')).toBe('TEACHER');
    expect(staffRoleOf('GIANG VIEN')).toBe('TEACHER');
    expect(staffRoleOf('GV')).toBe('TEACHER');
    expect(staffRoleOf('Chuyên viên')).toBe('EMPLOYEE');
    expect(staffRoleOf(null)).toBe('EMPLOYEE');
  });

  it('isUnitHeadTitle: trưởng đơn vị (không tính cấp phó)', () => {
    expect(isUnitHeadTitle('Trưởng phòng')).toBe(true);
    expect(isUnitHeadTitle(' TRUONG KHOA ')).toBe(true);
    expect(isUnitHeadTitle('Trưởng bộ môn')).toBe(true);
    expect(isUnitHeadTitle('Giám đốc Trung tâm')).toBe(true);
    expect(isUnitHeadTitle('Viện trưởng')).toBe(true);
    expect(isUnitHeadTitle('Chánh Văn phòng')).toBe(true);
    expect(isUnitHeadTitle('Phó Trưởng phòng')).toBe(false);
    expect(isUnitHeadTitle('Phó Giám đốc')).toBe(false);
    expect(isUnitHeadTitle('Chuyên viên')).toBe(false);
    expect(isUnitHeadTitle(null)).toBe(false);
  });

  it('staffRoleOf dùng loai_nhan_su cho cán bộ cơ hữu', () => {
    expect(staffRoleOf('CH', 'Giảng viên')).toBe('TEACHER');
    expect(staffRoleOf('CH', 'Giảng viên kiêm VCQL')).toBe('TEACHER');
    expect(staffRoleOf('CH', 'Giảng viên (HĐ toàn thời gian)')).toBe('TEACHER');
    expect(staffRoleOf('CH', 'Giảng viên (hưu trí)')).toBe('EMPLOYEE');
    expect(staffRoleOf('CH', 'Chuyên viên')).toBe('EMPLOYEE');
    expect(staffRoleOf('CH', 'Viên chức Quản lý')).toBe('EMPLOYEE');
    expect(staffRoleOf('CH', null)).toBe('EMPLOYEE');
  });

  it('isGuardStaffType: nhân viên bảo vệ', () => {
    expect(isGuardStaffType('Nhân viên Bảo vệ')).toBe(true);
    expect(isGuardStaffType(' NHAN VIEN BAO VE ')).toBe(true);
    expect(isGuardStaffType('Nhân viên')).toBe(false);
    expect(isGuardStaffType('Nhân viên Lái xe')).toBe(false);
    expect(isGuardStaffType(null)).toBe(false);
  });

  it('isActingUnitHeadTitle: quyền trưởng / phó phụ trách', () => {
    expect(isActingUnitHeadTitle('Quyền Trưởng Bộ môn trực thuộc Khoa')).toBe(true);
    expect(isActingUnitHeadTitle('Phó Trưởng phòng phụ trách')).toBe(true);
    expect(isActingUnitHeadTitle('Phó Trưởng khoa phụ trách')).toBe(true);
    expect(isActingUnitHeadTitle('Phó Trưởng Bộ môn phụ trách thuộc Khoa')).toBe(true);
    expect(isActingUnitHeadTitle('Phó Trưởng phòng')).toBe(false);
    expect(isActingUnitHeadTitle('Trưởng phòng')).toBe(false);
    expect(isActingUnitHeadTitle('Phó Bí thư Đoàn Thanh niên')).toBe(false);
    expect(isActingUnitHeadTitle(null)).toBe(false);
  });

  it('staffRoleOf theo dữ liệu thật: TG → TEACHER; CH theo đơn vị', () => {
    expect(staffRoleOf('TG')).toBe('TEACHER');
    expect(staffRoleOf(' tg ')).toBe('TEACHER');
    expect(staffRoleOf('CH')).toBe('EMPLOYEE');
  });

  it('semesterCodeOf chuẩn hóa về HKnn, không lặp HKHK', () => {
    expect(semesterCodeOf(' 2025-2026 ', '1')).toBe('2025-2026_HK01');
    expect(semesterCodeOf('2026-2027', 'HK01')).toBe('2026-2027_HK01');
    expect(semesterCodeOf('2026-2027', ' hk3 ')).toBe('2026-2027_HK03');
    expect(semesterNameOf('2026-2027', 'HK01')).toBe(
      'Học kỳ 1 năm học 2026-2027',
    );
  });

  it('toIsoDate nhận yyyy-MM-dd, ISO, dd/MM/yyyy', () => {
    expect(toIsoDate('2026-11-09')).toBe('2026-11-09');
    expect(toIsoDate('2026-11-09T00:00:00')).toBe('2026-11-09');
    expect(toIsoDate('9/11/2026')).toBe('2026-11-09');
    expect(toIsoDate('abc')).toBeNull();
    expect(toIsoDate(null)).toBeNull();
  });

  it('toUelDate đổi sang dd/MM/yyyy cho API TKB UEL', () => {
    expect(toUelDate('2026-11-09')).toBe('09/11/2026');
    expect(toUelDate('9/11/2026')).toBe('09/11/2026');
    expect(toUelDate('abc')).toBe('abc');
  });

  it('sessionTimesOf tính giờ từ tiết đầu đến tiết cuối', () => {
    const periods = new Map([
      [1, { startTime: '07:00:00', endTime: '07:50:00' }],
      [2, { startTime: '07:50', endTime: '08:40' }],
      [3, { startTime: '08:50:00', endTime: '09:40:00' }],
    ]);
    expect(sessionTimesOf('2026-11-09', 1, 3, periods)).toEqual({
      start: '2026-11-09T07:00:00+07:00',
      end: '2026-11-09T09:40:00+07:00',
    });
    expect(sessionTimesOf('2026-11-09', 2, 1, periods)).toEqual({
      start: '2026-11-09T07:50:00+07:00',
      end: '2026-11-09T08:40:00+07:00',
    });
    expect(sessionTimesOf('2026-11-09', 2, 5, periods)).toBeNull();
    expect(sessionTimesOf('2026-11-09', null, 2, periods)).toBeNull();
  });

  it('sessionTimesFromClock dùng giờ API, sai/thiếu → null', () => {
    expect(sessionTimesFromClock('2026-11-12', '07:00', '11:00')).toEqual({
      start: '2026-11-12T07:00:00+07:00',
      end: '2026-11-12T11:00:00+07:00',
    });
    expect(sessionTimesFromClock('2026-11-12', '7:30', '9:15:00')).toEqual({
      start: '2026-11-12T07:30:00+07:00',
      end: '2026-11-12T09:15:00+07:00',
    });
    expect(sessionTimesFromClock('2026-11-12', null, '11:00')).toBeNull();
    expect(sessionTimesFromClock('2026-11-12', '11:00', '07:00')).toBeNull();
    expect(sessionTimesFromClock('2026-11-12', '25:00', '26:00')).toBeNull();
    expect(sessionTimesFromClock('2026-11-12', 'sáng', '11:00')).toBeNull();
  });

  it('sessionTimesFromStart: giờ kết thúc API sai ⇒ suy từ buổi cùng tiết, không có thì 50 phút/tiết', () => {
    const learned = new Map([['13|3', 150]]);
    // UEL trả 17:45 → 17:35 cho buổi 1 tiết tối: dùng 50 phút/tiết.
    expect(
      sessionTimesFromStart('2026-11-20', '17:45', 13, 1, learned),
    ).toEqual({
      start: '2026-11-20T17:45:00+07:00',
      end: '2026-11-20T18:35:00+07:00',
    });
    expect(
      sessionTimesFromStart(
        '2026-11-20',
        '17:45',
        13,
        3,
        new Map([['13|3', 165]]),
      ),
    ).toEqual({
      start: '2026-11-20T17:45:00+07:00',
      end: '2026-11-20T20:30:00+07:00',
    });
    expect(
      sessionTimesFromStart('2026-11-20', null, 13, 1, learned),
    ).toBeNull();
    expect(
      sessionTimesFromStart('2026-11-20', '17:45', 13, null, learned),
    ).toBeNull();
    expect(
      sessionTimesFromStart('2026-11-20', '23:30', 1, 1, learned),
    ).toBeNull(); // qua ngày
  });

  it('lecturerNamesOf bỏ học hàm/học vị, tách nhiều GV, chuẩn hóa hoa/thường', () => {
    expect(lecturerNamesOf('TS. Lê Thanh Hòa')).toEqual(['lê thanh hòa']);
    expect(lecturerNamesOf('PGS.TS. Nguyễn  Văn A, ThS. Trần Thị B')).toEqual([
      'nguyễn văn a',
      'trần thị b',
    ]);
    expect(lecturerNamesOf('GS. TSKH. Phạm C; CN. Đỗ D')).toEqual([
      'phạm c',
      'đỗ d',
    ]);
    expect(lecturerNamesOf('Thảo Nguyên')).toEqual(['thảo nguyên']); // "Th" đầu tên không phải học vị
    expect(lecturerNamesOf(null)).toEqual([]);
  });

  it('codeListOf tách mã, bỏ trống/trùng', () => {
    expect(codeListOf(['GV0001', ' GV0001 ', '', '22.001'])).toEqual([
      'GV0001',
      '22.001',
    ]);
    expect(codeListOf('GV0001, 22.001\nK240000001')).toEqual([
      'GV0001',
      '22.001',
      'K240000001',
    ]);
    expect(codeListOf(undefined)).toEqual([]);
  });

  it('eachDate liệt kê cả 2 đầu, qua tháng', () => {
    expect(eachDate('2026-11-29', '2026-12-02')).toEqual([
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
    ]);
  });

  it('roomNameOf kèm cơ sở', () => {
    expect(roomNameOf('A.101', 'A101', 'Cơ sở chính')).toBe(
      'A.101 - Cơ sở chính',
    );
    expect(roomNameOf(null, 'A101', null)).toBe('A101');
  });

  it('cohortOfClass đọc khóa từ mã lớp UEL', () => {
    expect(cohortOfClass('K22406')).toBe(22);
    expect(cohortOfClass('C22603BT-2')).toBe(22);
    expect(cohortOfClass('k19405T')).toBe(19);
    expect(cohortOfClass('B17501.DKH')).toBe(17);
    expect(cohortOfClass('K08403')).toBe(8);
    expect(cohortOfClass('IE2026')).toBe(26);
    expect(cohortOfClass('BSKTSDH2019')).toBe(19);
    expect(cohortOfClass('BCU IB04')).toBeNull();
    expect(cohortOfClass(null)).toBeNull();
  });

  it('isCohortInScope: giữ từ K22, giữ lớp không rõ khóa', () => {
    expect(isCohortInScope('K22406', 22)).toBe(true);
    expect(isCohortInScope('K26401', 22)).toBe(true);
    expect(isCohortInScope('K21401', 22)).toBe(false);
    expect(isCohortInScope('K08403', 22)).toBe(false);
    expect(isCohortInScope('TDSVUEB2024', 22)).toBe(true);
    expect(isCohortInScope('BSKTSDH2019', 22)).toBe(false);
    expect(isCohortInScope('BCU IB04', 22)).toBe(true);
  });

  it('leadershipTitleOf: BGH / Đảng ủy theo chuc_vu, bỏ qua Đoàn Thanh niên', () => {
    expect(leadershipTitleOf('Hiệu trưởng')).toBe('HIEU_TRUONG');
    expect(leadershipTitleOf('Quyền Hiệu trưởng')).toBe('HIEU_TRUONG');
    expect(leadershipTitleOf('Phó Hiệu trưởng')).toBe('PHO_HIEU_TRUONG');
    expect(leadershipTitleOf('Bí thư Đảng ủy')).toBe('BI_THU');
    expect(leadershipTitleOf('Phó Bí thư Đảng ủy')).toBe('PHO_BI_THU');
    expect(leadershipTitleOf('Bí thư Đoàn Thanh niên')).toBeNull();
    expect(leadershipTitleOf('Phó Bí thư Đoàn Thanh niên')).toBeNull();
    expect(leadershipTitleOf('Trưởng phòng')).toBeNull();
    expect(leadershipTitleOf(null)).toBeNull();
  });

  it('unitHeadRank: trưởng Khoa/Phòng trước, trưởng bộ môn thuộc Khoa xếp sau', () => {
    expect(unitHeadRank('Trưởng khoa')).toBe(1);
    expect(unitHeadRank('Trưởng phòng')).toBe(1);
    expect(unitHeadRank('Viện trưởng')).toBe(1);
    expect(unitHeadRank('Giám đốc Thư viện')).toBe(1);
    expect(unitHeadRank('Phó Trưởng khoa phụ trách')).toBe(2);
    expect(unitHeadRank('Phó Trưởng phòng phụ trách')).toBe(2);
    expect(unitHeadRank('Trưởng Bộ môn trực thuộc Khoa')).toBe(3);
    expect(unitHeadRank('Giám đốc Trung tâm thuộc Khoa')).toBe(3);
    expect(unitHeadRank('Quyền Trưởng Bộ môn trực thuộc Khoa')).toBe(4);
    expect(unitHeadRank('Phó Trưởng Bộ môn phụ trách thuộc Khoa')).toBe(4);
    expect(unitHeadRank('Phó Trưởng khoa')).toBeNull();
    expect(unitHeadRank('Chuyên viên')).toBeNull();
  });

  it('isSubUnitName: bộ môn / trung tâm', () => {
    expect(isSubUnitName('Bộ môn Toán kinh tế')).toBe(true);
    expect(isSubUnitName('Trung tâm Ngoại ngữ')).toBe(true);
    expect(isSubUnitName('Khoa Kinh tế')).toBe(false);
  });
});
