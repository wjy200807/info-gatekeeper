# 信息守门员 · CloudBase 云托管镜像
# 本项目零第三方运行时依赖，因此镜像内不需要 npm install，构建快且没有依赖风险。

FROM node:20-alpine

# 时区设为上海，避免日志时间错位
RUN apk add --no-cache tzdata \
    && cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime \
    && echo "Asia/Shanghai" > /etc/timezone \
    && apk del tzdata

WORKDIR /app

# 只复制运行所需内容，不带 node_modules、日志和测试文件
COPY package.json ./
COPY server ./server
COPY public ./public
COPY data ./data

# 平台会通过环境变量注入 PORT，这里给一个本地兜底值
ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

# 以非 root 用户运行，降低容器内权限风险
USER node

CMD ["node", "server/index.js"]
