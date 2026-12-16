ALTER TABLE "mcp_rate_limits" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_rate_limits" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_requests" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;