import { createExtension } from "@cognigy/extension-tools";
import { freshserviceConnection } from "./connections/freshserviceConnection";
import { freshserviceKnowledgeConnector } from "./knowledgeConnectors/freshserviceConnector";

export default createExtension({
	nodes: [],
	connections: [freshserviceConnection],
	knowledge: [freshserviceKnowledgeConnector],
	options: {
		label: "Freshservice (Knowledge Connector)"
	}
});
