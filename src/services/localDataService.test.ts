/* eslint-disable import/first -- Jest mocks must be declared before the imports they replace. */
const mockDeleted: string[] = [];
const mockExisting = new Set<string>(['/doc/avatars/avatar-1.jpg', '/doc/exports', '/cache/ojt-previews']);

jest.mock('expo-file-system', () => {
  class MockFile {
    uri: string;
    constructor(...parts: ({ uri?: string } | string)[]) {
      this.uri = parts
        .map((part) => (typeof part === 'string' ? part : (part.uri ?? '')))
        .join('/')
        .replace(/\/+/g, '/');
    }
    get exists() {
      return mockExisting.has(this.uri);
    }
    delete() {
      mockDeleted.push(this.uri);
      mockExisting.delete(this.uri);
    }
  }

  class MockDirectory {
    uri: string;
    constructor(...parts: ({ uri?: string } | string)[]) {
      this.uri = parts
        .map((part) => (typeof part === 'string' ? part : (part.uri ?? '')))
        .join('/')
        .replace(/\/+/g, '/');
    }
    get exists() {
      return mockExisting.has(this.uri);
    }
    delete() {
      mockDeleted.push(this.uri);
      mockExisting.delete(this.uri);
    }
  }

  return {
    File: MockFile,
    Directory: MockDirectory,
    Paths: { document: '/doc', cache: '/cache' },
  };
});

import { purgeLocalAccountFiles } from './localDataService';

beforeEach(() => {
  mockDeleted.length = 0;
  mockExisting.clear();
  mockExisting.add('/doc/avatars/avatar-1.jpg');
  mockExisting.add('/doc/exports');
  mockExisting.add('/cache/ojt-previews');
});

describe('purgeLocalAccountFiles', () => {
  it('deletes the avatar, exported forms, and preview cache', async () => {
    await purgeLocalAccountFiles(1, null);

    expect(mockDeleted).toEqual(expect.arrayContaining([
      '/doc/avatars/avatar-1.jpg',
      '/doc/exports',
      '/cache/ojt-previews',
    ]));
  });

  it('also removes a legacy stored avatar name', async () => {
    mockExisting.add('/doc/avatars/old-name.jpg');

    await purgeLocalAccountFiles(1, 'old-name.jpg');

    expect(mockDeleted).toContain('/doc/avatars/old-name.jpg');
  });

  it('does nothing when the files are already gone', async () => {
    mockExisting.clear();

    await expect(purgeLocalAccountFiles(1, 'missing.jpg')).resolves.toBeUndefined();
    expect(mockDeleted).toEqual([]);
  });
});
