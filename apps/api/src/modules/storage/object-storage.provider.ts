import { Injectable, Logger } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import {
  BaseProvider,
  type InvokeContext,
  type ProviderConfig,
  type ProviderDescriptor,
  ProviderError,
} from '@shuzi/contracts';
import { sha256Hex, signS3Request } from './s3-sign';

/**
 * 对象存储上传（S3 兼容协议）。
 *
 * 定位：**可选件**。默认不创建配置，`storage.upload` 由本地 Provider 兜底
 * （产物留在本机路径）。当用户需要「公网可访问的 URL」时（数字人、平台发布、
 * CDN 分发等），再启用这里并填 endpoint/bucket/AK/SK。
 *
 * 兼容范围（都是 S3 协议）：
 *   - 火山引擎 TOS：https://tos-s3-cn-beijing.volces.com
 *   - 阿里云 OSS：https://s3.oss-cn-hangzhou.aliyuncs.com
 *   - MinIO / Cloudflare R2 / AWS S3 / 七牛等
 *
 * 注意：不同厂商的 S3 兼容端点对「虚拟主机 vs 路径风格」支持不一致，
 * 因此两者都支持，配置里可切换。
 */

interface StorageOptions {
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  publicBaseUrl: string;
  pathPrefix: string;
  addressing: 'virtual-host' | 'path';
}

@Injectable()
export class ObjectStorageProvider extends BaseProvider {
  private readonly logger = new Logger(ObjectStorageProvider.name);

  readonly descriptor: ProviderDescriptor = {
    id: 'object-storage',
    label: '对象存储（可选）',
    vendor: '火山 TOS / 阿里 OSS / S3 兼容',
    requiresPaidKey: true,
    capabilities: ['storage.upload'],
    operations: {
      'hotspot.ranking': [],
      'hotspot.works': [],
      'hotspot.categories': [],
      'content.extract': [],
      'content.rewrite': [],
      'llm.chat': [],
      'tts.synthesize': [],
      'tts.clone': [],
      'asr.transcribe': [],
      'image.generate': [],
      'video.generate': [],
      'avatar.render': [],
      'video.compose': [],
      'publish.video': [],
      'storage.upload': ['upload'],
    },
    fields: [
      {
        key: 'endpoint',
        label: '服务商 / Endpoint',
        type: 'select',
        required: true,
        defaultValue: 'tos-s3-cn-beijing.volces.com',
        // 选服务商时把 region 与寻址方式一起带出，少填两项
        options: [
          {
            label: '火山引擎 TOS（北京）',
            value: 'tos-s3-cn-beijing.volces.com',
            link: 'https://console.volcengine.com/tos/bucket',
            defaults: { region: 'cn-beijing', addressing: 'virtual-host' },
          },
          {
            label: '阿里云 OSS（杭州）',
            value: 's3.oss-cn-hangzhou.aliyuncs.com',
            link: 'https://oss.console.aliyun.com/bucket',
            defaults: {
              region: 'oss-cn-hangzhou',
              addressing: 'virtual-host',
            },
          },
          {
            label: 'AWS S3',
            value: 's3.amazonaws.com',
            link: 'https://s3.console.aws.amazon.com/s3/home',
            defaults: { region: 'us-east-1', addressing: 'virtual-host' },
          },
          {
            label: 'Cloudflare R2 / MinIO / 其它（选后手填域名）',
            value: '',
            defaults: { region: '', addressing: 'path' },
          },
        ],
        allowCustom: true,
        helpText: '选一家自动带出 Region；自建或代理直接改成自己的域名',
      },
      {
        key: 'region',
        label: 'Region',
        type: 'text',
        required: true,
        defaultValue: 'cn-beijing',
        placeholder: 'cn-beijing / oss-cn-hangzhou / us-east-1',
        helpText: '选好服务商后自动带出，可改；自建通常填 us-east-1 或 auto',
      },
      {
        key: 'bucket',
        label: 'Bucket',
        type: 'text',
        required: true,
        placeholder: 'shuzi-assets',
      },
      {
        key: 'accessKey',
        label: 'Access Key',
        type: 'password',
        required: true,
        secret: true,
      },
      {
        key: 'secretKey',
        label: 'Secret Key',
        type: 'password',
        required: true,
        secret: true,
      },
      {
        key: 'publicBaseUrl',
        label: '公网访问域名（可选）',
        type: 'text',
        required: false,
        placeholder: 'https://cdn.example.com',
        helpText:
          '留空则用 Endpoint 拼；桶是私有读时必须填 CDN 或已授权的自定义域名',
      },
      {
        key: 'pathPrefix',
        label: '路径前缀',
        type: 'text',
        required: false,
        defaultValue: 'shuzi',
        helpText: '对象会存到 <前缀>/<年>/<月>/<随机名>.<扩展名>',
      },
      {
        key: 'addressing',
        label: '寻址方式',
        type: 'select',
        defaultValue: 'virtual-host',
        options: [
          { label: '虚拟主机（bucket.endpoint）', value: 'virtual-host' },
          { label: '路径风格（endpoint/bucket）', value: 'path' },
        ],
        helpText: '虚拟主机更常见；MinIO/自建通常用路径风格',
      },
    ],
    setupSteps: [
      '在对象存储控制台创建存储桶，按需设为「公有读」或绑定 CDN',
      '创建有该桶读写权限的 AccessKey（子账号更安全）',
      '选好上面的服务商，把 Region / Bucket / AK / SK 填进来即可',
    ],
    notes: '可选件：不配置时产物保存在本机，配置后返回公开 URL',
  };

  override async invoke(
    operation: string,
    input: unknown,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<unknown> {
    if (operation !== 'upload') {
      throw new ProviderError(
        'NOT_FOUND',
        `对象存储不支持操作: ${operation}`,
        this.descriptor.id,
        'storage.upload',
      );
    }
    const opts = this.readOptions(ctx.config);
    const data = (input ?? {}) as Record<string, unknown>;

    const buffer = await this.readPayload(data);
    const contentType = String(data.contentType ?? 'application/octet-stream');
    const ext =
      String(data.filename ?? 'file')
        .split('.')
        .pop()
        ?.replace(/[^a-zA-Z0-9]/g, '') || 'bin';
    const key = this.buildKey(opts, ext);

    await this.put(opts, key, buffer, contentType);

    const url = opts.publicBaseUrl
      ? `${opts.publicBaseUrl.replace(/\/+$/, '')}/${key}`
      : `${this.baseUrl(opts)}/${key}`;

    this.logger.log(`已上传对象存储：${key}（${buffer.length} 字节）`);
    return {
      url,
      key,
      size: buffer.length,
      bucket: opts.bucket,
      kind: 'object-storage',
    };
  }

  /** 只校验配置完整性；真实探测一次 HeadBucket 会因桶策略差异误报 */
  override async healthCheck(
    _operation: string,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<{ ok: boolean; detail?: string }> {
    try {
      const opts = this.readOptions(ctx.config);
      return { ok: true, detail: `配置完整：${opts.bucket}@${opts.endpoint}` };
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
  }

  /* ────────────────────── 内部实现 ────────────────────── */

  private readOptions(config: ProviderConfig): StorageOptions {
    const o = config.options as Record<string, unknown>;
    const endpoint = String(o.endpoint ?? '')
      .replace(/^https?:\/\//, '')
      .replace(/\/+$/, '');
    const region = String(o.region ?? '').trim();
    const bucket = String(o.bucket ?? '').trim();
    const accessKey = String(o.accessKey ?? '').trim();
    const secretKey = String(o.secretKey ?? '').trim();

    const missing: string[] = [];
    if (!endpoint) missing.push('Endpoint');
    if (!region) missing.push('Region');
    if (!bucket) missing.push('Bucket');
    if (!accessKey || !secretKey) missing.push('Access Key / Secret Key');
    if (missing.length) {
      throw new ProviderError(
        'CONFIG_MISSING',
        `对象存储缺少配置：${missing.join('、')}`,
        this.descriptor.id,
        'storage.upload',
      );
    }

    return {
      endpoint,
      region,
      bucket,
      accessKey,
      secretKey,
      publicBaseUrl: String(o.publicBaseUrl ?? '').trim(),
      pathPrefix: String(o.pathPrefix ?? 'shuzi').replace(/^\/+|\/+$/g, ''),
      addressing: o.addressing === 'path' ? 'path' : 'virtual-host',
    };
  }

  /** 输入支持 base64（语音合成产物）或本地文件路径 */
  private async readPayload(data: Record<string, unknown>): Promise<Buffer> {
    const base64 = String(data.base64 ?? '').trim();
    if (base64) {
      return Buffer.from(base64.replace(/^data:[^;]+;base64,/, ''), 'base64');
    }
    const path = String(data.path ?? '').trim();
    if (path) {
      try {
        return await readFile(path);
      } catch {
        throw new ProviderError(
          'INVALID_ARGUMENT',
          `读取待上传文件失败：${path}`,
          this.descriptor.id,
          'storage.upload',
        );
      }
    }
    throw new ProviderError(
      'INVALID_ARGUMENT',
      '上传需要 base64 内容或本地文件路径',
      this.descriptor.id,
      'storage.upload',
    );
  }

  private buildKey(opts: StorageOptions, ext: string): string {
    const now = new Date();
    const yyyy = String(now.getFullYear());
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const prefix = opts.pathPrefix ? `${opts.pathPrefix}/` : '';
    return `${prefix}${yyyy}/${mm}/${randomUUID()}.${ext}`;
  }

  private baseUrl(opts: StorageOptions): string {
    return opts.addressing === 'virtual-host'
      ? `https://${opts.bucket}.${opts.endpoint}`
      : `https://${opts.endpoint}/${opts.bucket}`;
  }

  private async put(
    opts: StorageOptions,
    key: string,
    buffer: Buffer,
    contentType: string,
  ): Promise<void> {
    const host =
      opts.addressing === 'virtual-host'
        ? `${opts.bucket}.${opts.endpoint}`
        : opts.endpoint;
    const path =
      opts.addressing === 'virtual-host' ? `/${key}` : `/${opts.bucket}/${key}`;
    const url = `https://${host}${path}`;
    const payloadHash = sha256Hex(buffer);

    const signed = signS3Request({
      accessKey: opts.accessKey,
      secretKey: opts.secretKey,
      region: opts.region,
      method: 'PUT',
      host,
      path,
      headers: { 'content-type': contentType },
      payloadHash,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    try {
      const resp = await fetch(url, {
        method: 'PUT',
        headers: signed as Record<string, string>,
        body: buffer,
        signal: controller.signal,
      });
      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        throw new ProviderError(
          resp.status === 401 || resp.status === 403
            ? 'AUTH_FAILED'
            : 'UPSTREAM_ERROR',
          `对象存储上传失败（HTTP ${resp.status}）：${text.slice(0, 160) || '无返回内容'}`,
          this.descriptor.id,
          'storage.upload',
          resp.status >= 500,
        );
      }
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      const aborted = e instanceof Error && e.name === 'AbortError';
      throw new ProviderError(
        aborted ? 'TIMEOUT' : 'UPSTREAM_ERROR',
        aborted
          ? '上传超时（120 秒）'
          : `连接对象存储失败：${e instanceof Error ? e.message : String(e)}`,
        this.descriptor.id,
        'storage.upload',
        true,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
