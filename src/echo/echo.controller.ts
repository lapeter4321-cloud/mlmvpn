import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  echoRequestSchema,
  echoResponseSchema,
  type EchoRequest,
  type EchoResponse,
} from './echo.schema.js';

@Public()
@ApiTags('echo')
@Controller('echo')
export class EchoController {
  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Validate a message with Zod and echo it back' })
  @ApiOkResponse({
    description: 'The validated message',
    standardSchema: echoResponseSchema,
  })
  echo(@Body({ schema: echoRequestSchema }) request: EchoRequest): EchoResponse {
    return { message: request.message };
  }
}
