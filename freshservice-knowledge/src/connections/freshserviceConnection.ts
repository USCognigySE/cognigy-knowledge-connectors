import { IConnectionSchema } from "@cognigy/extension-tools";

export type FreshserviceConnection = {
	domain: string;
	apiKey: string;
};

export const freshserviceConnection: IConnectionSchema = {
	type: "freshservice",
	label: "Freshservice (API key)",
	fields: [
		{ fieldName: "domain" },
		{ fieldName: "apiKey" }
	]
};
