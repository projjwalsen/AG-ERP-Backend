import pino from 'pino';
import pinoHttp from 'pino-http';

const istFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

const formatIstTime = () => `${istFormatter.format(new Date())} IST`;

const usePretty = process.env.LOG_PRETTY !== 'false';

const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  timestamp: () => `,"time":"${formatIstTime()}"`,
  transport: usePretty
    ? {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: false,
          ignore: 'pid,hostname,req,res,responseTime',
          singleLine: false,
        },
      }
    : undefined,
});

const getIp = (req: any) => {
  const forwardedFor = req.headers["x-forwarded-for"];

  if (typeof forwardedFor === "string") {
    return forwardedFor.split(",")[0].trim();
  }

  return req.ip || req.socket?.remoteAddress || "unknown";
};

const httpLogger = pinoHttp({
  logger,

  autoLogging: true,

  customSuccessMessage: (req, res, responseTime) => {
    return `${req.method} ${req.url} ${res.statusCode} - ${getIp(req)} took ${responseTime} ms`;
  },

  customErrorMessage: (req, res, _error, responseTime?: number) => {
    return `${req.method} ${req.url} ${res.statusCode} - ${getIp(req)} took ${responseTime ?? 0} ms`;
  },

  serializers: {
    req() {
      return undefined;
    },
    res() {
      return undefined;
    },
  },
});

export { logger, httpLogger };
