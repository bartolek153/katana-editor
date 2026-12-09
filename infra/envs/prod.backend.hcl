# terraform -chdir=infra/main init -backend-config=../envs/prod.backend.hcl -backend-config="bucket=katana-tfstate-<conta>"
key          = "katana/prod.tfstate"
region       = "us-east-1"
use_lockfile = true
encrypt      = true
