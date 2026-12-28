import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateBucketCommand, CreateMultipartUploadCommand,
  DeleteObjectsCommand, GetObjectCommand, HeadBucketCommand, HeadObjectCommand, ListObjectsV2Command, ListPartsCommand,
  PutBucketCorsCommand, PutObjectCommand, S3Client, UploadPartCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export * from './fonts.js';

export type StorageConfig = {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Адрес, по которому хранилище видит браузер. Нужен, если внутри Docker адрес другой. */
  publicEndpoint?: string;
};

export function storageConfigFrom(env: NodeJS.ProcessEnv): StorageConfig {
  const need = (key: string) => {
    const v = env[key];
    if (!v) throw new Error(`Не задана переменная ${key}`);
    return v;
  };
  return {
    endpoint: need('S3_ENDPOINT'),
    region: env.S3_REGION || 'auto',
    bucket: need('S3_BUCKET'),
    accessKeyId: need('S3_ACCESS_KEY_ID'),
    secretAccessKey: need('S3_SECRET_ACCESS_KEY'),
    ...(env.S3_PUBLIC_ENDPOINT ? { publicEndpoint: env.S3_PUBLIC_ENDPOINT } : {}),
  };
}

export const assetPrefix = (workspaceId: string, assetId: string) => `assets/${workspaceId}/${assetId}/`;

export const exportPrefix = (workspaceId: string, exportId: string) => `exports/${workspaceId}/${exportId}/`;

export type StoredPart = { part: number; etag: string; size: number };

const SIGN_SECONDS = 3600;
/** Ссылка одинаковая в пределах получаса, иначе браузер заново качал бы миниатюры при каждом обновлении списка. */
const WINDOW_MS = 30 * 60 * 1000;
const CACHE_LIMIT = 20_000;

const isMissing = (e: unknown) =>
  ['NotFound', 'NoSuchKey', 'NoSuchUpload', 'NoSuchBucket'].includes((e as { name?: string })?.name ?? '') ||
  (e as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode === 404;

export class Storage {
  private readonly s3: S3Client;
  private readonly signer: S3Client;
  private readonly bucket: string;
  private readonly urls = new Map<string, string>();
  private window = 0;

  constructor(config: StorageConfig) {
    const client = (endpoint: string) =>
      new S3Client({
        endpoint,
        region: config.region,
        credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
        forcePathStyle: true,
        // R2 не понимает новые контрольные суммы SDK, а в подписанной ссылке их нечем посчитать.
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
    this.bucket = config.bucket;
    this.s3 = client(config.endpoint);
    this.signer = config.publicEndpoint ? client(config.publicEndpoint) : this.s3;
  }

  // ---------- выгрузка по частям ----------

  /** Тип намеренно общий: чужой файл не должен открыться в браузере как страница. */
  async createUpload(key: string): Promise<string> {
    const r = await this.s3.send(
      new CreateMultipartUploadCommand({ Bucket: this.bucket, Key: key, ContentType: 'application/octet-stream' }),
    );
    if (!r.UploadId) throw new Error('Хранилище не вернуло UploadId');
    return r.UploadId;
  }

  /** Размер входит в подпись: больше заявленного по ссылке не отправить. */
  signPart(key: string, uploadId: string, part: number, size: number): Promise<string> {
    return getSignedUrl(
      this.signer,
      new UploadPartCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId, PartNumber: part, ContentLength: size }),
      { expiresIn: SIGN_SECONDS, signableHeaders: new Set(['host', 'content-length']) },
    );
  }

  /** null: такой выгрузки уже нет. */
  async listParts(key: string, uploadId: string): Promise<StoredPart[] | null> {
    const out: StoredPart[] = [];
    let marker: string | undefined;
    try {
      do {
        const r = await this.s3.send(
          new ListPartsCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId, PartNumberMarker: marker }),
        );
        for (const p of r.Parts ?? []) out.push({ part: p.PartNumber!, etag: p.ETag!, size: p.Size! });
        marker = r.IsTruncated ? r.NextPartNumberMarker : undefined;
      } while (marker);
    } catch (e) {
      if (isMissing(e)) return null;
      throw e;
    }
    return out;
  }

  async completeUpload(key: string, uploadId: string, parts: StoredPart[]): Promise<void> {
    await this.s3.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket, Key: key, UploadId: uploadId,
        MultipartUpload: {
          Parts: [...parts].sort((a, b) => a.part - b.part).map((p) => ({ PartNumber: p.part, ETag: p.etag })),
        },
      }),
    );
  }

  async abortUpload(key: string, uploadId: string): Promise<void> {
    await this.s3
      .send(new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId }))
      .catch((e: unknown) => {
        if (!isMissing(e)) throw e;
      });
  }

  // ---------- файлы ----------

  async size(key: string): Promise<number | null> {
    try {
      return (await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }))).ContentLength ?? null;
    } catch (e) {
      if (isMissing(e)) return null;
      throw e;
    }
  }

  async read(key: string, signal?: AbortSignal): Promise<Readable> {
    const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }), { abortSignal: signal });
    return r.Body as Readable;
  }

  /** Небольшой файл целиком. null: такого нет. */
  async bytes(key: string): Promise<Buffer | null> {
    try {
      const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return Buffer.from(await r.Body!.transformToByteArray());
    } catch (e) {
      if (isMissing(e)) return null;
      throw e;
    }
  }
  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
  }

  /** Возвращает размер. Большие файлы уходят частями и не держатся в памяти. */
  async uploadFile(key: string, path: string, contentType: string): Promise<number> {
    const { size } = await stat(path);
    await new Upload({
      client: this.s3,
      partSize: 16 * 1024 * 1024,
      queueSize: 4,
      params: { Bucket: this.bucket, Key: key, Body: createReadStream(path), ContentType: contentType },
    }).done();
    return size;
  }

  async signGet(key: string): Promise<string> {
    const window = Math.floor(Date.now() / WINDOW_MS) * WINDOW_MS;
    if (window !== this.window || this.urls.size > CACHE_LIMIT) {
      this.urls.clear();
      this.window = window;
    }
    const cached = this.urls.get(key);
    if (cached) return cached;
    const url = await getSignedUrl(this.signer, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      expiresIn: SIGN_SECONDS,
      signingDate: new Date(window),
    });
    this.urls.set(key, url);
    return url;
  }

  /** Ссылка для наших же серверов: по внутреннему адресу. */
  signInternal(key: string): Promise<string> {
    return getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.bucket, Key: key }), { expiresIn: SIGN_SECONDS });
  }

  /** Ссылка, по которой браузер сразу сохраняет файл под нужным именем. */
  signDownload(key: string, fileName: string): Promise<string> {
    return getSignedUrl(
      this.signer,
      new GetObjectCommand({ Bucket: this.bucket, Key: key, ResponseContentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}` }),
      { expiresIn: SIGN_SECONDS },
    );
  }

  async deletePrefix(prefix: string): Promise<void> {
    if (!/^((assets|exports|runs)\/[^/]+\/[^/]+\/|assets\/[^/]+\/[^/]+\/frames\/)$/.test(prefix)) throw new Error(`Опасный префикс: ${prefix}`);
    for (;;) {
      const r = await this.s3.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix }));
      const keys = (r.Contents ?? []).map((o) => ({ Key: o.Key! }));
      if (!keys.length) return;
      const d = await this.s3.send(new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: keys, Quiet: true } }));
      if (d.Errors?.length) throw new Error(`Не удалилось: ${d.Errors[0]!.Key} ${d.Errors[0]!.Message}`);
    }
  }

  // ---------- первичная настройка ----------

  /** Создаёт бакет, если его нет, и разрешает сайту отправлять в него части. */
  async setup(origins: string[]): Promise<string[]> {
    const log: string[] = [];
    try {
      await this.s3.send(new HeadBucketCommand({ Bucket: this.bucket }));
      log.push(`Бакет ${this.bucket} найден`);
    } catch (e) {
      if (!isMissing(e)) throw e;
      await this.s3.send(new CreateBucketCommand({ Bucket: this.bucket }));
      log.push(`Бакет ${this.bucket} создан`);
    }
    try {
      await this.s3.send(
        new PutBucketCorsCommand({
          Bucket: this.bucket,
          CORSConfiguration: {
            CORSRules: [
              { AllowedOrigins: origins, AllowedMethods: ['GET', 'HEAD', 'PUT'], AllowedHeaders: ['*'], ExposeHeaders: ['ETag', 'Content-Range', 'Content-Length'], MaxAgeSeconds: 3600 },
            ],
          },
        }),
      );
      log.push(`CORS настроен для ${origins.join(', ')}`);
    } catch (e) {
      const { name } = e as Error;
      if (name === 'NotImplemented') log.push('MinIO: CORS открыт по умолчанию, настраивать не нужно');
      else if (name === 'AccessDenied') {
        log.push(`У ключа нет прав менять CORS. Настройте его в панели R2: методы GET, HEAD, PUT, адрес ${origins.join(', ')}, заголовки *`);
      } else throw e;
    }
    return log;
  }
}
