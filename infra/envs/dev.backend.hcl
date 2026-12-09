# terraform -chdir=infra/main init -backend-config=../envs/dev.backend.hcl -backend-config="bucket=katana-tfstate-<conta>"
key          = "katana/dev.tfstate"
region       = "us-east-1"
use_lockfile = true
encrypt      = true
