set -euo pipefail

BUCKET="${BUCKET:-softbands-frontend}"
ENDPOINT="https://storage.yandexcloud.net"
PROFILE="${AWS_PROFILE:-yandex}"

cd "$(dirname "$0")/../frontend"

echo "→ Building Vite bundle…"
npm run build

echo "→ Syncing assets/ (long cache) to s3://$BUCKET/"
# Hashed asset filenames are immutable — cache forever. index.html is handled separately below.
aws --profile "$PROFILE" --endpoint-url "$ENDPOINT" \
  s3 sync ./dist/ "s3://$BUCKET/" \
  --delete \
  --exclude "index.html" \
  --cache-control "public, max-age=31536000, immutable"

echo "→ Uploading index.html (no-cache) to s3://$BUCKET/"
aws --profile "$PROFILE" --endpoint-url "$ENDPOINT" \
  s3 cp ./dist/index.html "s3://$BUCKET/index.html" \
  --cache-control "no-cache, must-revalidate" \
  --content-type "text/html; charset=utf-8"

echo
echo "✓ Deployed."
echo "  https://$BUCKET.website.yandexcloud.net"
