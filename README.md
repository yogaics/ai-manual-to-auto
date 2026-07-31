# 🧾 GroceryGist

Snap a photo of a grocery receipt and let AI do the rest: it reads the receipt,
extracts and categorizes every line item, tracks your spend, writes a plain-English
summary, and answers questions like *"how much did I spend on snacks this month?"*.

Built for the AWS Builder Center **Weekend Annoying Task Challenge**.

## 🎬 Demo

Video walkthrough: **<YOUTUBE_URL>**

## What it does

- **Snap → parse.** Upload a receipt photo; Amazon Bedrock (Nova Lite **vision**) turns
  it into structured JSON (store, date, items, category, total).
- **Trust check.** Line items are summed and compared to the printed total; mismatches
  are **flagged** instead of silently skewing your stats.
- **Understand.** Running total, category breakdown, an **AI spending summary**, and a
  **natural-language Q&A** box over your own receipts.
- **Weekly, automatically.** An EventBridge cron generates a weekly recap (optionally
  emailed via SES).

## Architecture

```
                 ┌── API Gateway (HTTP API) ── UI + JSON API
 Browser ─photo──┤
   │             └─ presigned POST ─► Amazon S3 (private bucket)
   │                                       │ s3:ObjectCreated
   ▼                                       ▼
 poll ◄─────────────────────────  AWS Lambda (Node 22, arm64)
                                    ├─► Amazon Bedrock — Nova Lite (vision → JSON)
                                    ├─► Amazon DynamoDB (items per month)
 EventBridge (weekly cron) ────────►┘   └─► Amazon SES (optional weekly email)
```

One Lambda, three triggers (HTTP / S3 upload / weekly schedule). All serverless.

**AWS services:** Bedrock (Nova Lite), Lambda, S3, DynamoDB, API Gateway, EventBridge,
SES, IAM, CloudWatch.

## Project layout

```
lambda/       index.mjs (handler + API + Bedrock vision), package.json, static/ (frontend)
terraform/    S3 (+event), DynamoDB, Lambda, API Gateway, EventBridge, IAM
```

## Deploy

Prerequisites: AWS credentials with **Bedrock Nova access**, Terraform, Node.js.
The region must have Amazon Bedrock Nova enabled (default: `us-east-1`).

```bash
cd lambda && npm install --omit=dev && cd ..
cd terraform
cp terraform.tfvars.example terraform.tfvars   # set your aws_profile
terraform init
terraform apply
```

`terraform output app_url` prints the live URL.

## Cost

Effectively free for personal use. Nova Lite vision is a fraction of a cent per receipt;
Lambda, S3, DynamoDB (on-demand), API Gateway and EventBridge sit in / near the Free Tier.

## Teardown

```bash
cd terraform && terraform destroy
```

## License

MIT
