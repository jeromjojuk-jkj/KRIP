# KRIP: the shop, the admin portal and the vendor portal in one small container. No npm packages are needed.
FROM node:20-alpine
WORKDIR /app
COPY . .
RUN mkdir -p var && chown -R node:node var
USER node
ENV HOST=0.0.0.0
# 8080 shop · 8081 admin portal · 8082 vendor portal. With SHOP_HOST / ADMIN_HOST / VENDOR_HOST set, all three
# sites are served on 8080 and told apart by web address.
EXPOSE 8080 8081 8082
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:${PORT:-8080}/api/stock > /dev/null || exit 1
CMD ["node", "server/index.js"]
