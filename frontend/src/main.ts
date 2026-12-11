import { createApp } from 'vue'

import App from './App.vue'
import router from './router'
import { startAppScheduler } from './data/scheduler'
import { installAutomationApi } from './api/automation'
import './styles/global.css'

// 协作式调度心跳：下载/发布分块任务让出主线程时，心跳滞后可被观测。
startAppScheduler()
installAutomationApi()

const app = createApp(App)
app.use(router)
app.mount('#app')
