import { CognitoJwtVerifier } from "aws-jwt-verify";
import { parseWebEndpoint } from "../api/web-function.js";
import { createConversationServer } from "./web-server.js";

const { WEB_ORIGIN, CLIENT_ID, USER_POOL_ID, AWS_LAMBDA_HTTP_ENDPOINT,
  AWS_LAMBDA_METADATA_API, AWS_LAMBDA_METADATA_TOKEN } = process.env;
if (!AWS_LAMBDA_METADATA_API || !AWS_LAMBDA_METADATA_TOKEN) {
  throw new Error("The Web Function ZIP requires a Lambda runtime");
}
if (!WEB_ORIGIN || !CLIENT_ID || !USER_POOL_ID) {
  throw new Error("WEB_ORIGIN, CLIENT_ID and USER_POOL_ID are required");
}

const verifier = CognitoJwtVerifier.create({
  userPoolId: USER_POOL_ID,
  clientId: CLIENT_ID,
  tokenUse: "access",
  scope: "toyama-preview/read",
});
const { host, port } = parseWebEndpoint(AWS_LAMBDA_HTTP_ENDPOINT ?? "");

createConversationServer({
  allowedOrigin: WEB_ORIGIN,
  verify: token => verifier.verify(token),
}).listen(port, host);
