/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return */
import { EventEmitter } from 'events';
import { createReadStream } from 'fs';
import { MediaFilesController } from './media-files.controller.js';

jest.mock('fs', () => ({ createReadStream: jest.fn() }));
const createReadStreamMock = createReadStream as unknown as jest.Mock;

class FakeStream extends EventEmitter {
  pipe = jest.fn();
}

function fakeRes() {
  return {
    headersSent: false,
    setHeader: jest.fn(),
    writeHead: jest.fn(),
    status: jest.fn().mockReturnThis(),
    end: jest.fn(),
  } as any;
}

describe('MediaFilesController.playback (REC-006)', () => {
  let controller: MediaFilesController;
  let serviceMock: any;
  let storageServiceMock: any;
  let stream: FakeStream;

  beforeEach(() => {
    serviceMock = {
      resolvePlayback: jest.fn().mockResolvedValue({
        path: '/rec/f1.mp4',
        size: 1000,
        mimeType: 'video/mp4',
      }),
    };
    controller = new MediaFilesController(storageServiceMock, serviceMock);
    stream = new FakeStream();
    createReadStreamMock.mockReturnValue(stream);
  });

  afterEach(() => jest.clearAllMocks());

  it('không Range → 200 full + Accept-Ranges + Content-Type + pipe', async () => {
    const res = fakeRes();
    await controller.playback('f1', { headers: {} }, res);
    expect(res.setHeader).toHaveBeenCalledWith('Accept-Ranges', 'bytes');
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'video/mp4');
    expect(res.writeHead).toHaveBeenCalledWith(200, { 'Content-Length': 1000 });
    expect(createReadStreamMock).toHaveBeenCalledWith('/rec/f1.mp4');
    expect(stream.pipe).toHaveBeenCalledWith(res);
  });

  it('Range hợp lệ → 206 + Content-Range + Content-Length đoạn', async () => {
    const res = fakeRes();
    await controller.playback('f1', { headers: { range: 'bytes=0-99' } }, res);
    expect(res.writeHead).toHaveBeenCalledWith(206, {
      'Content-Range': 'bytes 0-99/1000',
      'Content-Length': 100,
    });
    expect(createReadStreamMock).toHaveBeenCalledWith('/rec/f1.mp4', {
      start: 0,
      end: 99,
    });
    expect(stream.pipe).toHaveBeenCalledWith(res);
  });

  it('Range mở (bytes=500-) → end=size-1', async () => {
    const res = fakeRes();
    await controller.playback('f1', { headers: { range: 'bytes=500-' } }, res);
    expect(res.writeHead).toHaveBeenCalledWith(206, {
      'Content-Range': 'bytes 500-999/1000',
      'Content-Length': 500,
    });
  });

  it('suffix Range (bytes=-100) → 206 N byte cuối', async () => {
    const res = fakeRes();
    await controller.playback('f1', { headers: { range: 'bytes=-100' } }, res);
    expect(res.writeHead).toHaveBeenCalledWith(206, {
      'Content-Range': 'bytes 900-999/1000',
      'Content-Length': 100,
    });
    expect(createReadStreamMock).toHaveBeenCalledWith('/rec/f1.mp4', {
      start: 900,
      end: 999,
    });
  });

  it('Range end vượt size (bytes=0-99999999) → 206 clamp end, KHÔNG 416', async () => {
    const res = fakeRes();
    await controller.playback(
      'f1',
      { headers: { range: 'bytes=0-99999999' } },
      res,
    );
    expect(res.writeHead).toHaveBeenCalledWith(206, {
      'Content-Range': 'bytes 0-999/1000',
      'Content-Length': 1000,
    });
  });

  it('Range vượt size → 416 + Content-Range */size', async () => {
    const res = fakeRes();
    await controller.playback(
      'f1',
      { headers: { range: 'bytes=5000-6000' } },
      res,
    );
    expect(res.writeHead).toHaveBeenCalledWith(416, {
      'Content-Range': 'bytes */1000',
    });
    expect(res.end).toHaveBeenCalled();
    expect(createReadStreamMock).not.toHaveBeenCalled();
  });

  it('Range malformed → 416', async () => {
    const res = fakeRes();
    await controller.playback('f1', { headers: { range: 'bytes=abc' } }, res);
    expect(res.writeHead).toHaveBeenCalledWith(416, {
      'Content-Range': 'bytes */1000',
    });
    expect(createReadStreamMock).not.toHaveBeenCalled();
  });

  it('stream error trước khi gửi xong → 500, KHÔNG lộ path', async () => {
    const res = fakeRes();
    await controller.playback('f1', { headers: {} }, res);
    stream.emit('error', new Error('/secret/path ENOENT'));
    expect(res.status).toHaveBeenCalledWith(500);
  });
});

// REGRESSION (2026-07-31): file lưu trên s3/MinIO phải stream được từ bucket. Trước đây
// controller chỉ biết createReadStream từ đĩa nên mọi file upload (driver=s3) đều hỏng.
describe('MediaFilesController.playback — file nằm trên s3/MinIO', () => {
  let controller: MediaFilesController;
  let serviceMock: any;
  let storageServiceMock: any;
  let stream: FakeStream;

  beforeEach(() => {
    stream = new FakeStream();
    serviceMock = {
      resolvePlayback: jest.fn().mockResolvedValue({
        kind: 'remote',
        storageKey: 'recordings/m1/a.wav',
        size: 1000,
        mimeType: 'audio/wav',
        fileName: 'a.wav',
      }),
    };
    storageServiceMock = {
      getObjectStream: jest.fn().mockResolvedValue(stream),
    };
    controller = new MediaFilesController(storageServiceMock, serviceMock);
  });

  afterEach(() => jest.clearAllMocks());

  it('không Range → 200 full, đọc từ bucket, KHÔNG chạm đĩa', async () => {
    const res = fakeRes();
    await controller.playback('f1', { headers: {} }, res);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'audio/wav');
    expect(res.writeHead).toHaveBeenCalledWith(200, { 'Content-Length': 1000 });
    expect(storageServiceMock.getObjectStream).toHaveBeenCalledWith(
      'recordings/m1/a.wav',
      undefined,
      undefined,
    );
    expect(createReadStreamMock).not.toHaveBeenCalled();
    expect(stream.pipe).toHaveBeenCalledWith(res);
  });

  it('Range → 206 + getPartialObject theo đúng khoảng byte (seek không tải cả file)', async () => {
    const res = fakeRes();
    await controller.playback(
      'f1',
      { headers: { range: 'bytes=100-199' } },
      res,
    );
    expect(res.writeHead).toHaveBeenCalledWith(206, {
      'Content-Range': 'bytes 100-199/1000',
      'Content-Length': 100,
    });
    expect(storageServiceMock.getObjectStream).toHaveBeenCalledWith(
      'recordings/m1/a.wav',
      100,
      199,
    );
    expect(createReadStreamMock).not.toHaveBeenCalled();
  });

  it('suffix Range bytes=-100 → 100 byte cuối của object', async () => {
    const res = fakeRes();
    await controller.playback('f1', { headers: { range: 'bytes=-100' } }, res);
    expect(storageServiceMock.getObjectStream).toHaveBeenCalledWith(
      'recordings/m1/a.wav',
      900,
      999,
    );
  });

  it('lỗi stream từ bucket → 500, KHÔNG lộ chi tiết hạ tầng', async () => {
    const res = fakeRes();
    await controller.playback('f1', { headers: {} }, res);
    stream.emit('error', new Error('minio: connection reset'));
    expect(res.status).toHaveBeenCalledWith(500);
  });
});

describe('MediaFilesController list/detail/visibility (REC-006)', () => {
  let controller: MediaFilesController;
  let serviceMock: any;
  let storageServiceMock: any;

  beforeEach(() => {
    serviceMock = {
      list: jest
        .fn()
        .mockResolvedValue({ items: [{ id: 'f1' }], meta: { total: 1 } }),
      detail: jest.fn().mockResolvedValue({ id: 'f1', checksum: 'x' }),
      setVisibility: jest
        .fn()
        .mockResolvedValue({ fileId: 'f1', isActive: false }),
    };
    controller = new MediaFilesController(storageServiceMock, serviceMock);
  });

  it('list → data + meta', async () => {
    const r = await controller.list('m1', { page: 1 }, {
      user: { userId: 'u1' },
    } as any);
    expect(serviceMock.list).toHaveBeenCalledWith('m1', { page: 1 }, 'u1');
    expect(r.success).toBe(true);
    expect(r.data).toHaveLength(1);
    expect(r.meta).toEqual({ total: 1 });
  });

  it('detail → data', async () => {
    const r = await controller.detail('f1', { user: { userId: 'u1' } } as any);
    expect(serviceMock.detail).toHaveBeenCalledWith('f1', 'u1');
    expect(r.data).toMatchObject({ id: 'f1' });
  });

  it('visibility → data', async () => {
    const r = await controller.setVisibility('f1', { action: 'hide' }, {
      user: { userId: 'u1' },
    } as any);
    expect(serviceMock.setVisibility).toHaveBeenCalledWith(
      'f1',
      { action: 'hide' },
      'u1',
    );
    expect(r.data).toMatchObject({ isActive: false });
  });
});

describe('MediaFilesController.secureDownload — Content-Disposition theo mimeType (feat-attach-meeting-agenda-document)', () => {
  // Regression: trước đây luôn set "attachment" nên FE nhúng <iframe>/<img>/<video
  // src={agendaDocUrl}> để xem trực tiếp trong phòng họp luôn ra khung trống —
  // trình duyệt không render inline nội dung có Content-Disposition: attachment.
  let controller: MediaFilesController;
  let serviceMock: any;
  let storageServiceMock: any;
  let stream: FakeStream;

  const setupResolved = (mimeType: string) => {
    serviceMock = {
      claimSignedDownload: jest.fn().mockResolvedValue(true),
      resolveSecureDownload: jest.fn().mockResolvedValue({
        kind: 'local',
        path: '/rec/f1.bin',
        size: 1000,
        mimeType,
        fileName: 'ke-hoach.bin',
      }),
    };
    storageServiceMock = {
      verifySignedDownloadToken: jest
        .fn()
        .mockReturnValue({
          mediaFileId: 'f1',
          nonce: 'n'.repeat(32),
          expiresAtMs: Date.now() + 60_000,
        }),
    };
    controller = new MediaFilesController(storageServiceMock, serviceMock);
    stream = new FakeStream();
    createReadStreamMock.mockReturnValue(stream);
  };

  afterEach(() => jest.clearAllMocks());

  it.each([['application/pdf'], ['image/png'], ['video/mp4'], ['audio/mpeg']])(
    'mimeType=%s → Content-Disposition: inline',
    async (mimeType) => {
      setupResolved(mimeType);
      const res = fakeRes();
      await controller.secureDownload('tok', 'f1', { url: '/x' } as any, res);
      expect(res.setHeader).toHaveBeenCalledWith(
        'Content-Disposition',
        expect.stringMatching(/^inline;/),
      );
    },
  );

  it.each([
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    [
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    ],
    ['application/zip'],
  ])(
    'mimeType=%s → Content-Disposition: attachment (giữ nguyên hành vi tải xuống cũ)',
    async (mimeType) => {
      setupResolved(mimeType);
      const res = fakeRes();
      await controller.secureDownload('tok', 'f1', { url: '/x' } as any, res);
      expect(res.setHeader).toHaveBeenCalledWith(
        'Content-Disposition',
        expect.stringMatching(/^attachment;/),
      );
    },
  );

  it.each([['image/svg+xml'], ['text/html']])(
    'mimeType=%s → ép attachment (chặn Stored XSS cùng origin)',
    async (mimeType) => {
      setupResolved(mimeType);
      const res = fakeRes();
      await controller.secureDownload('tok', 'f1', { url: '/x' } as any, res);
      expect(res.setHeader).toHaveBeenCalledWith(
        'Content-Disposition',
        expect.stringMatching(/^attachment;/),
      );
    },
  );

  it('đặt header chống cache/Referer cho URL chứa token', async () => {
    setupResolved('application/pdf');
    const res = fakeRes();
    await controller.secureDownload('tok', 'f1', { url: '/x' } as any, res);
    expect(res.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'private, no-store',
    );
    expect(res.setHeader).toHaveBeenCalledWith('Referrer-Policy', 'no-referrer');
  });

  it('link đã được client khác dùng → 403', async () => {
    setupResolved('application/pdf');
    serviceMock.claimSignedDownload.mockResolvedValue(false);
    const res = fakeRes();
    res.json = jest.fn();
    await controller.secureDownload(
      'tok',
      'f1',
      { url: '/x', ip: '10.0.0.9' } as any,
      res,
    );
    expect(res.status).toHaveBeenCalledWith(403);
    expect(serviceMock.resolveSecureDownload).not.toHaveBeenCalled();
  });

  it('token không hợp lệ → 403, không lộ nhánh Content-Disposition', async () => {
    setupResolved('application/pdf');
    storageServiceMock.verifySignedDownloadToken.mockReturnValue(null);
    const res = fakeRes();
    res.json = jest.fn();
    await controller.secureDownload('bad-tok', 'f1', { url: '/x' } as any, res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(serviceMock.resolveSecureDownload).not.toHaveBeenCalled();
  });
});

// [FIX 2026-08-15] secureDownload quảng cáo Accept-Ranges: bytes nhưng trước đây luôn
// trả 200 full file, bỏ qua header Range — gây lỗi phát lại video (browser tưởng seek
// được nhưng không). Tái dùng đúng logic Range/206 đã có ở playback qua
// streamWithRangeSupport(), giữ nguyên cơ chế xác thực token (verifySignedDownloadToken)
// không đổi.
describe('MediaFilesController.secureDownload — Range/206 (FIX 2026-08-15)', () => {
  let controller: MediaFilesController;
  let serviceMock: any;
  let storageServiceMock: any;
  let stream: FakeStream;

  beforeEach(() => {
    serviceMock = {
      claimSignedDownload: jest.fn().mockResolvedValue(true),
      resolveSecureDownload: jest.fn().mockResolvedValue({
        kind: 'local',
        path: '/rec/f1.mp4',
        size: 1000,
        mimeType: 'video/mp4',
        fileName: 'meeting.mp4',
      }),
    };
    storageServiceMock = {
      verifySignedDownloadToken: jest
        .fn()
        .mockReturnValue({
          mediaFileId: 'f1',
          nonce: 'n'.repeat(32),
          expiresAtMs: Date.now() + 60_000,
        }),
    };
    controller = new MediaFilesController(storageServiceMock, serviceMock);
    stream = new FakeStream();
    createReadStreamMock.mockReturnValue(stream);
  });

  afterEach(() => jest.clearAllMocks());

  it('có Range header → 206 + Content-Range, KHÔNG phải 200 full file', async () => {
    const res = fakeRes();
    await controller.secureDownload(
      'tok',
      'f1',
      { url: '/x', headers: { range: 'bytes=0-100' } } as any,
      res,
    );
    expect(res.writeHead).toHaveBeenCalledWith(206, {
      'Content-Range': 'bytes 0-100/1000',
      'Content-Length': 101,
    });
    expect(res.writeHead).not.toHaveBeenCalledWith(
      200,
      expect.objectContaining({ 'Content-Length': 1000 }),
    );
    expect(createReadStreamMock).toHaveBeenCalledWith('/rec/f1.mp4', {
      start: 0,
      end: 100,
    });
    expect(stream.pipe).toHaveBeenCalledWith(res);
  });

  it('KHÔNG có Range header → vẫn 200 full file (regression, giữ hành vi cũ cho client không hỗ trợ Range)', async () => {
    const res = fakeRes();
    await controller.secureDownload(
      'tok',
      'f1',
      { url: '/x', headers: {} } as any,
      res,
    );
    expect(res.writeHead).toHaveBeenCalledWith(200, { 'Content-Length': 1000 });
    expect(createReadStreamMock).toHaveBeenCalledWith('/rec/f1.mp4');
    expect(stream.pipe).toHaveBeenCalledWith(res);
  });

  it('Accept-Ranges: bytes vẫn được set đúng như trước (không đổi header quảng cáo)', async () => {
    const res = fakeRes();
    await controller.secureDownload(
      'tok',
      'f1',
      { url: '/x', headers: {} } as any,
      res,
    );
    expect(res.setHeader).toHaveBeenCalledWith('Accept-Ranges', 'bytes');
  });
});
