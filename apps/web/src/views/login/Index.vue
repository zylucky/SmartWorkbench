<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { useAuthStore } from '@/stores/auth';
import { ApiRequestError } from '@/api/client';

/**
 * 登录页。
 *
 * 没有注册入口 —— 账号只能由超管在「系统管理 → 账号管理」创建。
 * 记住的只是账号名，不保存密码（浏览器自己的密码管理器另说）。
 */
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const form = reactive({ username: '', password: '' });
const submitting = ref(false);
const errorText = ref('');

const REMEMBER_KEY = 'sw:last-username';

onMounted(() => {
  const remembered = localStorage.getItem(REMEMBER_KEY);
  if (remembered) form.username = remembered;
});

async function submit(): Promise<void> {
  errorText.value = '';
  if (!form.username.trim() || !form.password) {
    errorText.value = '请输入账号和密码';
    return;
  }

  submitting.value = true;
  try {
    const user = await auth.login({
      username: form.username.trim(),
      password: form.password,
    });
    localStorage.setItem(REMEMBER_KEY, user.username);

    if (user.mustChangePassword) {
      await router.replace({ name: 'change-password', query: { forced: '1' } });
      return;
    }

    const redirect = String(route.query.redirect ?? '');
    await router.replace(redirect || auth.firstAvailablePath());
  } catch (e) {
    errorText.value =
      e instanceof ApiRequestError ? e.message : '登录失败，请稍后重试';
    ElMessage.error(errorText.value);
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div ref="pageEl" class="login-page">
    <!--
      浅色水面背景（对齐 TikHub 登录页气质）：
      近白底色上浮着几道「丝绸水光」—— 细长柔光条经 SVG 湍流液化边缘，
      三组不同速度错向漂移，像水面光波在缓慢流动。纯装饰，pointer-events:none。
    -->
    <div class="flow-bg" aria-hidden="true">
      <svg class="flow-defs">
        <defs>
          <!-- 湍流位移（静态）：把丝光条边缘「液化」成水波轮廓；
               运动由外层 transform 漂移提供，保证丝滑 -->
          <filter id="flowFluid" x="-15%" y="-15%" width="130%" height="130%">
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.004 0.008"
              numOctaves="3"
              seed="11"
              result="noise"
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="noise"
              scale="80"
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        </defs>
      </svg>
      <div class="flow-shift s1"><div class="flow-layer" /></div>
      <div class="flow-shift s2"><div class="flow-layer flow-layer-alt" /></div>
      <!-- 丝绸水光条：细长柔光，错向漂移 -->
      <div class="flow-shift s3">
        <div class="wisp w1" />
        <div class="wisp w2" />
        <div class="wisp w3" />
        <div class="wisp w4" />
        <div class="wisp w5" />
      </div>
      <div class="flow-shift s1">
        <div class="wisp w6" />
        <div class="wisp w7" />
      </div>
    </div>
    <div class="login-card">
      <section class="brand">
        <div class="brand-logo">
          <svg
            width="34"
            height="34"
            viewBox="0 0 28 28"
            fill="none"
            aria-hidden="true"
          >
            <rect
              x="1.5"
              y="1.5"
              width="25"
              height="25"
              rx="7"
              fill="#2B5AED"
            />
            <rect x="5.5" y="5.5" width="4" height="17" rx="1.5" fill="white" />
            <rect
              x="12"
              y="5.5"
              width="10.5"
              height="7"
              rx="1.5"
              fill="white"
              fill-opacity="0.92"
            />
            <rect
              x="12"
              y="15.5"
              width="10.5"
              height="7"
              rx="1.5"
              fill="white"
              fill-opacity="0.65"
            />
          </svg>
          <div>
            <div class="brand-cn">智能工作台</div>
            <div class="brand-en">SMART WORKBENCH</div>
          </div>
        </div>

        <h1 class="brand-title">内容生产，从热点到成片</h1>
        <p class="brand-desc">
          热点追踪、一站式生成、成片合成与服务配置，一个工作台完成。
        </p>

        <ul class="brand-points">
          <li><span class="dot" />多角色权限，按岗位开放菜单</li>
          <li><span class="dot" />服务商密钥加密存储，接口只回掩码</li>
          <li><span class="dot" />关键操作留痕，可追溯到人</li>
        </ul>
      </section>

      <section class="panel">
        <h2 class="panel-title">登录</h2>
        <p class="panel-sub">仅限已开通账号的团队成员</p>

        <el-form class="login-form" @submit.prevent="submit">
          <el-form-item label="账号">
            <el-input
              v-model="form.username"
              size="large"
              placeholder="请输入账号"
              autocomplete="username"
              :prefix-icon="'User'"
              @keyup.enter="submit"
            />
          </el-form-item>

          <el-form-item label="密码">
            <el-input
              v-model="form.password"
              type="password"
              size="large"
              placeholder="请输入密码"
              show-password
              autocomplete="current-password"
              :prefix-icon="'Lock'"
              @keyup.enter="submit"
            />
          </el-form-item>

          <div v-if="errorText" class="login-error">{{ errorText }}</div>

          <el-button
            class="login-btn"
            type="primary"
            size="large"
            :loading="submitting"
            native-type="submit"
          >
            登录
          </el-button>
        </el-form>

        <p class="panel-foot">
          没有账号或忘记密码，请联系超级管理员在「账号管理」中创建或重置。
        </p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.login-page {
  position: relative;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  /* 浅色暖白底：整体保持明亮，星云水彩淡雅地浮在上面 */
  background: linear-gradient(160deg, #f7f8fd 0%, #eef1fa 52%, #f3f1fb 100%);
  padding: 24px;
}

/* ────────────── 星云水波背景 ────────────── */

.flow-bg {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  z-index: 0;
}

.flow-defs {
  position: absolute;
  width: 0;
  height: 0;
}

/* 漂移层：transform 动画 = 真正的「流动」，大尺寸慢速、三层错向 */
.flow-shift {
  position: absolute;
  inset: -14%;
  will-change: transform;
}

.s1 {
  animation: flow-a 34s ease-in-out infinite;
}

.s2 {
  animation: flow-b 42s ease-in-out infinite;
}

@keyframes flow-a {
  0%,
  100% {
    transform: translate3d(-2.5%, -1.5%, 0) scale(1.06) rotate(-1.5deg);
  }
  50% {
    transform: translate3d(3%, 2.5%, 0) scale(1.14) rotate(1.5deg);
  }
}

@keyframes flow-b {
  0%,
  100% {
    transform: translate3d(2.5%, 1.5%, 0) scale(1.12) rotate(1deg);
  }
  50% {
    transform: translate3d(-3%, -2%, 0) scale(1.04) rotate(-2deg);
  }
}

/*
 * 星云水光网格：几团大面积柔光彼此重叠，经湍流位移「液化」轮廓，
 * 看到的是一整片流动的水光，而不是一颗颗独立的「光圈」。
 */
.flow-layer {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(
      58% 52% at 18% 22%,
      rgb(226 232 255 / 82%),
      transparent 68%
    ),
    radial-gradient(
      55% 50% at 82% 18%,
      rgb(222 236 255 / 80%),
      transparent 68%
    ),
    radial-gradient(
      60% 56% at 74% 82%,
      rgb(250 234 246 / 58%),
      transparent 68%
    ),
    radial-gradient(
      56% 52% at 22% 80%,
      rgb(218 244 252 / 62%),
      transparent 68%
    ),
    radial-gradient(
      48% 46% at 50% 50%,
      rgb(238 238 255 / 62%),
      transparent 72%
    ),
    linear-gradient(150deg, #f4f6fd 0%, #eef1fa 48%, #f3f1fb 100%);
  /* blur 调轻，湍流液化的水波纹理要能看出来 */
  filter: url(#flowFluid) blur(16px);
}

/* 第二层换一组色重，交错流动时色彩互相穿插 */
.flow-layer-alt {
  background:
    radial-gradient(
      52% 58% at 70% 26%,
      rgb(233 232 255 / 72%),
      transparent 68%
    ),
    radial-gradient(
      58% 48% at 28% 70%,
      rgb(224 238 255 / 72%),
      transparent 68%
    ),
    radial-gradient(
      50% 55% at 85% 75%,
      rgb(252 238 248 / 55%),
      transparent 68%
    ),
    radial-gradient(46% 50% at 12% 30%, rgb(222 246 253 / 58%), transparent 68%);
  opacity: 0.85;
}

/*
 * 丝绸水光条：细长柔光（两端渐隐），经湍流液化边缘。
 * 斜向排布 + 三层错向漂移 —— TikHub 登录页那种水面光波的质感。
 */
.wisp {
  position: absolute;
  border-radius: 50%;
  background: linear-gradient(
    90deg,
    transparent 0%,
    rgb(255 255 255 / 88%) 30%,
    rgb(255 255 255 / 92%) 55%,
    transparent 100%
  );
  filter: url(#flowFluid) blur(18px);
}

.w1 {
  width: 74vw;
  height: 11vw;
  left: -12%;
  top: 14%;
  transform: rotate(-24deg);
}

.w2 {
  width: 56vw;
  height: 8vw;
  left: 38%;
  top: 30%;
  transform: rotate(-18deg);
  opacity: 0.8;
}

.w3 {
  width: 66vw;
  height: 13vw;
  left: 6%;
  top: 58%;
  transform: rotate(-28deg);
  opacity: 0.9;
}

.w4 {
  width: 48vw;
  height: 7vw;
  left: 46%;
  top: 72%;
  transform: rotate(-21deg);
  opacity: 0.75;
}

.w5 {
  width: 58vw;
  height: 9vw;
  left: -8%;
  top: 84%;
  transform: rotate(-15deg);
  opacity: 0.7;
}

.w6 {
  width: 52vw;
  height: 8vw;
  left: 30%;
  top: 44%;
  transform: rotate(-30deg);
  opacity: 0.65;
}

.w7 {
  width: 44vw;
  height: 6vw;
  left: 52%;
  top: 8%;
  transform: rotate(-26deg);
  opacity: 0.6;
}

/* 划开层里的水光更白更亮，滑过时「拨开」露出亮水光 */

/* 第三组漂移：比 s1/s2 更慢、幅度更小，形成层次流速差 */
.s3 {
  animation: flow-c 48s ease-in-out infinite;
}

@keyframes flow-c {
  0%,
  100% {
    transform: translate3d(-1.5%, 1%, 0) rotate(0.6deg);
  }
  50% {
    transform: translate3d(2%, -1.5%, 0) rotate(-0.8deg);
  }
}

/* 划开层：更浓郁的水流，只在鼠标附近极软地显形（超大渐变、无硬边） */

/*
 * 水波拖尾：椭圆柔光，惯性跟随（lerp 在 JS 里做），
 * 朝运动方向轻微拉长 —— 划过水面留下的那道亮痕。
 */

@media (prefers-reduced-motion: reduce) {
  .s1,
  .s2,
  .s3 {
    animation: none !important;
  }
}

.login-card {
  position: relative;
  z-index: 3;
  display: grid;
  grid-template-columns: 1.1fr 1fr;
  width: 100%;
  max-width: 920px;
  min-height: 520px;
  background: #fff;
  border-radius: 16px;
  border: 1px solid #e5e6eb;
  overflow: hidden;
  /* 浅色背景上一层轻投影即可，重了会脏 */
  box-shadow: 0 20px 50px rgb(15 23 42 / 10%);
}

.brand {
  padding: 48px 44px;
  background: linear-gradient(160deg, #eef3ff 0%, #f7f9ff 100%);
  display: flex;
  flex-direction: column;
}

.brand-logo {
  display: flex;
  align-items: center;
  gap: 10px;
}

.brand-cn {
  font-size: 16px;
  font-weight: 600;
  color: #1f2329;
}

.brand-en {
  font-size: 10px;
  color: #8f959e;
  letter-spacing: 1.4px;
}

.brand-title {
  margin: 52px 0 14px;
  font-size: 28px;
  line-height: 1.4;
  font-weight: 600;
  color: #1f2329;
}

.brand-desc {
  margin: 0;
  font-size: 15px;
  line-height: 1.7;
  color: #646a73;
}

.brand-points {
  list-style: none;
  padding: 0;
  margin: 28px 0 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.brand-points li {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  color: #646a73;
}

.dot {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: #2b5aed;
  flex: 0 0 4px;
}

.panel {
  padding: 56px 48px;
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.panel-title {
  margin: 0;
  font-size: 22px;
  font-weight: 600;
  color: #1f2329;
}

.panel-sub {
  margin: 8px 0 30px;
  font-size: 14px;
  color: #8f959e;
}

.login-form :deep(.el-form-item__label) {
  font-size: 14px;
  color: #646a73;
}

.login-error {
  margin: -4px 0 12px;
  font-size: 14px;
  color: #d54941;
}

.login-btn {
  width: 100%;
  margin-top: 4px;
}

.panel-foot {
  margin: 18px 0 0;
  font-size: 14px;
  line-height: 1.7;
  color: #8f959e;
}

@media (max-width: 760px) {
  .login-card {
    grid-template-columns: 1fr;
    min-height: auto;
  }
  .brand {
    display: none;
  }
  .panel {
    padding: 36px 24px;
  }
}
</style>
