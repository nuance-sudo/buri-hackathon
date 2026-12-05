const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { App, BootstraplessSynthesizer, CfnOutput, Stack } = require('aws-cdk-lib');
const { Bucket } = require('aws-cdk-lib/aws-s3');
const { Code, Function, Runtime } = require('aws-cdk-lib/aws-lambda');
const { HttpApi, HttpMethod } = require('aws-cdk-lib/aws-apigatewayv2');
const { HttpLambdaIntegration } = require('aws-cdk-lib/aws-apigatewayv2-integrations');

const app = new App();
const stack = new Stack(app, 'ToyamaEmulatorSpike', {
  env: { account: '000000000000', region: 'us-east-1' },
  synthesizer: new BootstraplessSynthesizer(),
});
const bucket = new Bucket(stack, 'SpikeBucket');
const handler = new Function(stack, 'SpikeHandler', {
  runtime: Runtime.PYTHON_3_12,
  handler: 'index.handle',
  code: Code.fromInline(readFileSync(join(__dirname, 'handler.py'), 'utf8')),
});
const api = new HttpApi(stack, 'SpikeApi');
api.addRoutes({
  path: '/health',
  methods: [HttpMethod.GET],
  integration: new HttpLambdaIntegration('HealthIntegration', handler),
});

new CfnOutput(stack, 'BucketName', { value: bucket.bucketName });
new CfnOutput(stack, 'FunctionName', { value: handler.functionName });
new CfnOutput(stack, 'ApiId', { value: api.apiId });
