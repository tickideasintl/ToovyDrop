import type { Request, Response } from 'express';
import { validateHeaderValue } from 'node:http';
import type { Prisma } from '@prisma/client';
import { prisma } from '../src/app';
import { uploadViaGuestLink } from '../src/controllers/guestLinkController';

jest.mock('../src/app', () => ({
  prisma: {
    channel: { findUnique: jest.fn().mockResolvedValue({ ftpPath: '/uploads' }) },
    guestUploadLink: {
      findUnique: jest.fn().mockResolvedValue({ guestFolder: 'guest' }),
      update: jest.fn(),
    },
    file: { create: jest.fn().mockImplementation(({ data }) => Promise.resolve(data)) },
  },
}));

jest.mock('../src/services/guestLinkService', () => ({
  GuestLinkService: jest.fn().mockImplementation(() => ({
    validateToken: jest.fn().mockResolvedValue({
      success: true,
      data: { guestLink: { id: 'link-id' }, channel: { id: 'channel-id' } },
    }),
    incrementUploadCount: jest.fn(),
  })),
}));

jest.mock('../src/services/malwareScanner', () => ({
  __esModule: true,
  default: { scanFile: jest.fn().mockResolvedValue({ clean: true }) },
}));

jest.mock('../src/services/auditService', () => ({
  __esModule: true,
  default: { recordEvent: jest.fn() },
}));

jest.mock('fs-extra', () => ({
  ensureDir: jest.fn(),
  writeFile: jest.fn(),
  pathExists: jest.fn().mockResolvedValue(true),
  stat: jest.fn().mockResolvedValue({ size: 1 }),
  remove: jest.fn(),
}));

jest.mock('basic-ftp', () => ({
  Client: jest.fn().mockImplementation(() => ({
    ftp: {},
    access: jest.fn(),
    ensureDir: jest.fn(),
    uploadFrom: jest.fn(),
    close: jest.fn(),
  })),
}));

it('stores decoded guest filenames distinctly ' +
  'and keeps original names safe for preview headers', async () => {
  jest.useFakeTimers();
  try {
    for (const originalname of ['a\nb.txt', 'a\rb.txt', 'a_b.txt']) {
      const request = {
        params: { token: 'test-guest-token' },
        file: { originalname, mimetype: 'text/plain', size: 1, buffer: Buffer.from('x') },
      } as unknown as Request;
      const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };

      await uploadViaGuestLink(request, response as unknown as Response);

      expect(response.status).toHaveBeenCalledWith(201);
    }

    const create = prisma.file.create as unknown as jest.Mock<unknown, [Prisma.FileCreateArgs]>;
    const records = create.mock.calls.map(([{ data }]) => ({
      filename: data.filename,
      originalName: data.originalName,
      ftpPath: data.ftpPath,
    }));

    expect(records).toEqual(['a%0Ab.txt', 'a%0Db.txt', 'a_b.txt'].map(filename => ({
      filename,
      originalName: filename,
      ftpPath: `/uploads/guest/${filename}`,
    })));
    for (const { originalName } of records) {
      expect(() => validateHeaderValue(
        'Content-Disposition', `inline; filename="${originalName}"`,
      )).not.toThrow();
    }
  } finally {
    jest.useRealTimers();
  }
});
