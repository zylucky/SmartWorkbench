import { createApp } from 'vue';
import { createPinia } from 'pinia';
import ElementPlus from 'element-plus';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import * as ElementPlusIconsVue from '@element-plus/icons-vue';
import 'element-plus/dist/index.css';

import App from './App.vue';
import { router } from './router';
import './styles/index.css';
import { vPerm } from './directives/permission';

const app = createApp(App);

app.use(createPinia());
app.use(router);
app.use(ElementPlus, { locale: zhCn });

// 按权限显示/隐藏按钮（真正的拦截在后端）
app.directive('perm', vPerm);

// 全局注册 Element Plus 图标
for (const [key, component] of Object.entries(ElementPlusIconsVue)) {
  app.component(key, component);
}

/*
 * 等首次路由解析完再挂载。
 *
 * 直接用 app.mount() 时首帧的 route 还是未解析状态（matched 为空），
 * App.vue 会按「非公开页」渲染外壳 —— 刷新 /login 时会先闪一下
 * 顶栏 logo 与导航，再切回登录页。等 isReady 后首帧就是正确布局。
 */
void router.isReady().then(() => app.mount('#app'));
