CREATE TABLE "app_runtime_config" (
	"id" text PRIMARY KEY DEFAULT 'default' NOT NULL,
	"default_network_mode" text,
	"mainnet_access_mode" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_runtime_config_network_mode_known" CHECK ("app_runtime_config"."default_network_mode" is null or "app_runtime_config"."default_network_mode" in ('mainnet', 'testnet')),
	CONSTRAINT "app_runtime_config_access_mode_known" CHECK ("app_runtime_config"."mainnet_access_mode" is null or "app_runtime_config"."mainnet_access_mode" in ('private', 'public'))
);
