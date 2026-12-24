# 映像檔只包含程式本身。金鑰、設定、token 與用量紀錄都在執行時才從外面掛載進來。
# 版本與內容雜湊都固定，確保每次建置用的是同一份官方映像檔
FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f

ENV NODE_ENV=production
WORKDIR /app

# 只複製指名的檔案，不使用「COPY . .」，避免不小心包進機密。
# 程式檔屬於 root，執行程式的 node 使用者只能讀，不能修改。
COPY package.json ./
COPY src ./src
COPY gui ./gui

# 只有 data 資料夾可以寫入
RUN mkdir data && chown node:node data && chmod 700 data

# 不用 root 執行
USER node

CMD ["node", "src/index.js"]
