import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  BaseProvider,
  type InvokeContext,
  type ProviderConfig,
  type ProviderDescriptor,
  type ProviderOption,
  ProviderError,
} from '@shuzi/contracts';
import { signCosRequest } from './cos-sign';

/**
 * 对象存储上传（腾讯云 COS，原生 XML API）。
 *
 * 与 S3 兼容 Provider 的区别：
 *   - 走 COS 原生签名（q-sign-algorithm=sha1），不依赖 S3 兼容端点的差异
 *   - Bucket 名必须带 APPID（形如 shuzi-1250000000）
 *   - 可选对象 ACL（私有读 / 公有读），私有读需要配 CDN 或自定义域名才能公网访问
 *
 * 同样是**可选件**：不启用时 storage.upload 由本地 Provider 兜底。
 */

interface CosOptions {
  secretId: string;
  secretKey: string;
  region: string;
  bucket: string;
  publicBaseUrl: string;
  pathPrefix: string;
  acl: 'default' | 'private' | 'public-read';
}

@Injectable()
export class TencentCosProvider extends BaseProvider {
  private readonly logger = new Logger(TencentCosProvider.name);

  readonly descriptor: ProviderDescriptor = {
    id: 'tencent-cos',
    label: '对象存储（腾讯云 COS）',
    vendor: '腾讯云 · COS',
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
        key: 'secretId',
        label: 'SecretId',
        type: 'password',
        required: true,
        secret: true,
        helpText: '访问管理 → API 密钥管理',
        link: {
          label: '去创建密钥',
          url: 'https://console.cloud.tencent.com/cam/capi',
        },
      },
      {
        key: 'secretKey',
        label: 'SecretKey',
        type: 'password',
        required: true,
        secret: true,
      },
      {
        key: 'bucket',
        label: 'Bucket（含 APPID）',
        type: 'text',
        required: true,
        placeholder: 'shuzi-1250000000',
        dynamicOptions: true,
        allowCustom: true,
        helpText: '填好 SecretId / 地域后点「拉取云端列表」直接选，也可手填',
        link: {
          label: '去存储桶列表',
          url: 'https://console.cloud.tencent.com/cos/bucket',
        },
      },
      {
        key: 'region',
        label: '地域',
        type: 'select',
        defaultValue: 'ap-guangzhou',
        options: [
          { label: '广州 ap-guangzhou', value: 'ap-guangzhou' },
          { label: '上海 ap-shanghai', value: 'ap-shanghai' },
          { label: '北京 ap-beijing', value: 'ap-beijing' },
          { label: '成都 ap-chengdu', value: 'ap-chengdu' },
          { label: '中国香港 ap-hongkong', value: 'ap-hongkong' },
        ],
      },
      {
        key: 'acl',
        label: '对象读写权限',
        type: 'select',
        defaultValue: 'default',
        options: [
          { label: '跟随存储桶（推荐）', value: 'default' },
          { label: '公有读私有写', value: 'public-read' },
          { label: '私有读写', value: 'private' },
        ],
        helpText:
          '私有读时公网访问需要 CDN 或已授权的自定义域名（配下面的公网域名）',
      },
      {
        key: 'publicBaseUrl',
        label: '公网访问域名（可选）',
        type: 'text',
        required: false,
        placeholder: 'https://cdn.example.com',
        helpText: '留空则用 https://<bucket>.cos.<region>.myqcloud.com 拼',
      },
      {
        key: 'pathPrefix',
        label: '路径前缀',
        type: 'text',
        required: false,
        defaultValue: 'shuzi',
        helpText: '对象会存到 <前缀>/<年>/<月>/<随机名>.<扩展名>',
      },
    ],
    applyUrl: 'https://console.cloud.tencent.com/cos/bucket',
    setupSteps: [
      '创建存储桶，记下完整名称（含 -APPID）与地域',
      '访问管理创建 SecretId / SecretKey',
      '桶是私有读时，配置 CDN 或自定义域名并填到「公网访问域名」',
    ],
    notes: '可选件：不配置时产物保存在本机，配置后返回公网 URL',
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
      : `https://${this.host(opts)}/${key}`;

    this.logger.log(
      `已上传 COS：${opts.bucket}/${key}（${buffer.length} 字节）`,
    );
    return {
      url,
      key,
      size: buffer.length,
      bucket: opts.bucket,
      kind: 'tencent-cos',
    };
  }

  /**
   * 拉取账号下的存储桶列表。
   *
   * GET Service（https://cos.<region>.myqcloud.com/）返回 XML，
   * 只需要签名 host，不需要桶名 —— 正好解决「桶名必须带 APPID」的抄写痛点。
   */
  override async listOptions(
    field: string,
    input: {
      options: Record<string, unknown>;
      secrets: Record<string, string>;
    },
  ): Promise<ProviderOption[]> {
    if (field !== 'bucket') {
      throw new ProviderError(
        'NOT_FOUND',
        '该字段没有可拉取的列表，请直接填写',
        this.descriptor.id,
        'storage.upload',
      );
    }
    const o = { ...input.options, ...input.secrets } as Record<string, unknown>;
    const secretId = String(o.secretId ?? '').trim();
    const secretKey = String(o.secretKey ?? '').trim();
    const region = String(o.region ?? 'ap-guangzhou').trim() || 'ap-guangzhou';
    if (!secretId || !secretKey) {
      throw new ProviderError(
        'CONFIG_MISSING',
        '先填 SecretId / SecretKey，再拉取桶列表',
        this.descriptor.id,
        'storage.upload',
      );
    }

    const host = `cos.${region}.myqcloud.com`;
    const signed = signCosRequest({
      secretId,
      secretKey,
      method: 'GET',
      path: '/',
      headers: { host },
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const resp = await fetch(`https://${host}/`, {
        method: 'GET',
        headers: { Authorization: signed.authorization },
        signal: controller.signal,
      });
      const text = await resp.text();
      if (!resp.ok) {
        throw new ProviderError(
          resp.status === 401 || resp.status === 403
            ? 'AUTH_FAILED'
            : 'UPSTREAM_ERROR',
          `拉取桶列表失败（HTTP ${resp.status}）：密钥不正确或没有 ListBuckets 权限`,
          this.descriptor.id,
          'storage.upload',
          false,
        );
      }
      const buckets: ProviderOption[] = [];
      for (const m of text.matchAll(/<Bucket>([\s\S]*?)<\/Bucket>/g)) {
        const block = m[1] ?? '';
        const name = /<Name>([^<]+)<\/Name>/.exec(block)?.[1]?.trim();
        if (!name) continue;
        const location = /<Location>([^<]+)<\/Location>/
          .exec(block)?.[1]
          ?.trim();
        buckets.push({
          value: name,
          label: location ? `${name}（${location}）` : name,
        });
      }
      return buckets;
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      const aborted = e instanceof Error && e.name === 'AbortError';
      throw new ProviderError(
        aborted ? 'TIMEOUT' : 'UPSTREAM_ERROR',
        aborted
          ? '拉取桶列表超时，请稍后重试'
          : `连接 COS 失败：${e instanceof Error ? e.message : String(e)}`,
        this.descriptor.id,
        'storage.upload',
        true,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 真实探一次「读一个不存在的对象」：
   * 签名错误 → COS 返回 403；签名正确 → 404 NoSuchKey。
   * 不写对象、不产生存储费用。
   */
  override async healthCheck(
    _operation: string,
    ctx: InvokeContext & { config: ProviderConfig },
  ): Promise<{ ok: boolean; detail?: string }> {
    let opts: CosOptions;
    try {
      opts = this.readOptions(ctx.config);
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    }

    const host = this.host(opts);
    const path = '/healthcheck-probe';
    const signed = signCosRequest({
      secretId: opts.secretId,
      secretKey: opts.secretKey,
      method: 'HEAD',
      path,
      headers: { host },
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const resp = await fetch(`https://${host}${path}`, {
        method: 'HEAD',
        headers: { Authorization: signed.authorization },
        signal: controller.signal,
      });
      if (resp.status === 403) {
        return {
          ok: false,
          detail:
            'COS 返回 403：SecretId/SecretKey 不匹配、Bucket 名没带 APPID，或密钥没有该桶权限',
        };
      }
      if (resp.status === 404 || resp.ok) {
        return {
          ok: true,
          detail: `签名校验通过（${opts.bucket}@${opts.region}）`,
        };
      }
      return {
        ok: false,
        detail: `COS 返回 HTTP ${resp.status}，请检查地域与 Bucket 是否匹配`,
      };
    } catch (e) {
      const aborted = e instanceof Error && e.name === 'AbortError';
      return {
        ok: false,
        detail: aborted
          ? '探测超时（15 秒），请检查网络或地域'
          : `连接 COS 失败：${e instanceof Error ? e.message : String(e)}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /* ────────────────────── 内部实现 ────────────────────── */

  private readOptions(config: ProviderConfig): CosOptions {
    const o = config.options as Record<string, unknown>;
    const secretId = String(o.secretId ?? '').trim();
    const secretKey = String(o.secretKey ?? '').trim();
    const bucket = String(o.bucket ?? '').trim();
    const region = String(o.region ?? '').trim();

    const missing: string[] = [];
    if (!secretId || !secretKey) missing.push('SecretId / SecretKey');
    if (!bucket) missing.push('Bucket');
    if (!region) missing.push('地域');
    if (missing.length) {
      throw new ProviderError(
        'CONFIG_MISSING',
        `腾讯云 COS 缺少配置：${missing.join('、')}`,
        this.descriptor.id,
        'storage.upload',
      );
    }

    const acl =
      o.acl === 'public-read' || o.acl === 'private' ? o.acl : 'default';

    return {
      secretId,
      secretKey,
      region,
      bucket,
      publicBaseUrl: String(o.publicBaseUrl ?? '').trim(),
      pathPrefix: String(o.pathPrefix ?? 'shuzi').replace(/^\/+|\/+$/g, ''),
      acl,
    };
  }

  private host(opts: CosOptions): string {
    return `${opts.bucket}.cos.${opts.region}.myqcloud.com`;
  }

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

  private buildKey(opts: CosOptions, ext: string): string {
    const now = new Date();
    const yyyy = String(now.getFullYear());
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const prefix = opts.pathPrefix ? `${opts.pathPrefix}/` : '';
    return `${prefix}${yyyy}/${mm}/${randomUUID()}.${ext}`;
  }

  private async put(
    opts: CosOptions,
    key: string,
    buffer: Buffer,
    contentType: string,
  ): Promise<void> {
    const host = this.host(opts);
    const path = `/${key}`;

    const signHeaders: Record<string, string> = {
      host,
      'content-type': contentType,
    };
    // host 只参与签名，不手动发送（由 fetch 按 URL 生成，值相同）
    const sendHeaders: Record<string, string> = {
      'content-type': contentType,
    };
    if (opts.acl !== 'default') {
      // ACL 头必须一起签名，否则 COS 会按「头未参与签名」拒绝
      signHeaders['x-cos-acl'] = opts.acl;
      sendHeaders['x-cos-acl'] = opts.acl;
    }

    const signed = signCosRequest({
      secretId: opts.secretId,
      secretKey: opts.secretKey,
      method: 'PUT',
      path,
      headers: signHeaders,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    try {
      const resp = await fetch(`https://${host}${path}`, {
        method: 'PUT',
        headers: { ...sendHeaders, Authorization: signed.authorization },
        body: buffer,
        signal: controller.signal,
      });
      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        throw new ProviderError(
          resp.status === 401 || resp.status === 403
            ? 'AUTH_FAILED'
            : 'UPSTREAM_ERROR',
          `COS 上传失败（HTTP ${resp.status}）：${text.slice(0, 200) || '无返回内容'}`,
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
          : `连接 COS 失败：${e instanceof Error ? e.message : String(e)}`,
        this.descriptor.id,
        'storage.upload',
        true,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
