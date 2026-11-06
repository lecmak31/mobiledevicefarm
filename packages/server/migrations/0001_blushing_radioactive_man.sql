ALTER TABLE "devices" ADD COLUMN "battery_level" integer;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "battery_powered" boolean;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "battery_temperature" real;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "storage_used_percent" integer;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "health_updated_at" timestamp with time zone;