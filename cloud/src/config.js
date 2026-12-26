import 'dotenv/config';

/**
 * 集中配置。所有项来自环境变量，缺省值适配「复用服务器现有 MySQL + Halo + 本机 Node」的部署。
 */
export const config = {
  host: process.env.HOST || '127.0.0.1',
  port: parseInt(process.env.PORT || '3001', 10),
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, ''),

  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'aibar_app',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'aibar_cloud',
  },

  jwt: {
    secret: process.env.JWT_SECRET || '',
    expiresInSec: parseInt(process.env.JWT_EXPIRES_IN_SEC || '86400', 10),
  },

  /**
   * Halo 身份源。Halo 只负责「这个人是谁」，会话/租户/配置仍在本系统。
   * 三种模式对应线上不同版本与认证开关，部署时选一个即可，不需要改代码。
   */
  halo: {
    mode: (process.env.HALO_AUTH_MODE || 'local').trim(),
    baseUrl: (process.env.HALO_BASE_URL || 'http://127.0.0.1:8090').replace(/\/+$/, ''),
    /** halo-basic 模式用来验身份的接口（必须返回「当前用户」JSON，严格校验用户名一致） */
    verifyPath: process.env.HALO_VERIFY_PATH || '/apis/api.console.halo.run/v1alpha1/users/-',
    /**
     * 严格身份校验（默认开启，全国推广的安全底线）：
     * 只认「返回当前用户 JSON 且用户名与登录名一致」。有些反代/SSO 页面对错误密码
     * 也回 200 的 HTML 或错误 JSON，若只看状态码就等于任意密码可登录 —— 必须挡住。
     * 仅当确认线上接口形状特殊且已用真实账号实测后，才设 HALO_VERIFY_STRICT=false。
     */
    verifyStrict: (process.env.HALO_VERIFY_STRICT || 'true').trim().toLowerCase() !== 'false',
    /** halo-console 模式的公钥 / 登录路径 */
    publicKeyPath: process.env.HALO_PUBLIC_KEY_PATH || '/login/public-key',
    loginPath: process.env.HALO_LOGIN_PATH || '/login',
    usernameField: process.env.HALO_LOGIN_USER_FIELD || 'username',
    passwordField: process.env.HALO_LOGIN_PASS_FIELD || 'password',
    timeoutMs: parseInt(process.env.HALO_TIMEOUT_MS || '8000', 10),
  },

  /** 首次启动的引导管理员：只在 accounts 表为空时生效，建完即可在网页后台改密码 / 建账号。 */
  bootstrap: {
    username: process.env.AIBAR_BOOTSTRAP_USERNAME || '',
    password: process.env.AIBAR_BOOTSTRAP_PASSWORD || '',
    tenantName: process.env.AIBAR_BOOTSTRAP_TENANT || 'AiBAR 平台',
  },

  /** 登录失败限流（防全国推广后的口令爆破）：窗口内失败达上限即临时锁定。 */
  loginGuard: {
    windowMs: parseInt(process.env.LOGIN_GUARD_WINDOW_MS || '300000', 10),
    maxFailures: parseInt(process.env.LOGIN_GUARD_MAX_FAILURES || '5', 10),
  },

  gateway: {
    /** AES-256-GCM 主密钥（32 字节 hex）：用于加密托管的上游 provider Key */
    masterKey: process.env.GATEWAY_MASTER_KEY || '',
    /** 租户默认每日 token 配额 */
    defaultDailyTokenQuota: parseInt(process.env.GATEWAY_DAILY_QUOTA || '200000', 10),
    /** 单租户每分钟请求数上限 */
    rateLimitPerMinute: parseInt(process.env.GATEWAY_RATE_PER_MIN || '30', 10),
    /** 上游调用超时（ms） */
    requestTimeoutMs: parseInt(process.env.GATEWAY_TIMEOUT_MS || '60000', 10),
    /**
     * Vbeta / #69：scene 是一份 3D 场景 JSON（≥4 实体 / ≥3 组件 / ≥2 条读数且引用 params）。
     * 以前沿用 chat 的 2048 输出上限，实测经常在对象中间被拦腰截断 → JSON.parse 失败 →
     * 桌面端 requireRich 拒收 → 再白等一整轮完整模型调用。这是「生成非常慢」的头号根因。
     * 这里给 scene 单独一个够用的输出下限，并封顶防止请求体把成本顶穿。
     * 运维可按上游模型的真实上限用环境变量调整，不用改代码。
     */
    sceneOutputTokens: parseInt(process.env.GATEWAY_SCENE_OUTPUT_TOKENS || '4096', 10),
    sceneOutputTokensCap: parseInt(process.env.GATEWAY_SCENE_OUTPUT_TOKENS_CAP || '8192', 10),
    /** 结构 JSON 用低温更稳：字段名、括号、数值别乱飞。scene 温度硬上限 0.4。 */
    sceneTemperature: Number(process.env.GATEWAY_SCENE_TEMPERATURE ?? 0.2),
  },
};

/** 模型网关是否已具备运行条件（主密钥已配置；无 Key 也可走 mock 路由） */
export function gatewayConfigured() {
  return Boolean(config.gateway.masterKey);
}

/** 当前认证模式（给 /health 与网页登录页用，不泄露任何密钥） */
export function authMode() {
  return config.halo.mode;
}

/** 引导账号是否已配置 */
export function bootstrapConfigured() {
  return Boolean(config.bootstrap.username && config.bootstrap.password);
}
