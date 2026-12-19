# Docker 验证证据

> 八个产品全部纳入；“完整闭环”只表示镜像自带命令能够完成状态、创建、生产、消费和复查，不代表能够替代生产 SDK。

| 产品 | 工具入口 | 创建 | 生产/消费 | 结论 |
| :--- | :--- | :--- | :--- | :--- |
| [Kafka](/products/kafka/docker-tooling) | `/opt/kafka/bin/*.sh` | `kafka-topics.sh` | console producer/consumer | 完整闭环 |
| [Pulsar](/products/pulsar/docker-tooling) | `pulsar-admin` / `pulsar-client` | topics create | produce/consume | 完整闭环 |
| [Redis Streams](/products/redis-streams/docker-tooling) | `redis-cli` | `XGROUP CREATE` | `XADD` / `XREADGROUP` / `XACK` | 完整闭环 |
| [RocketMQ](/products/rocketmq/docker-tooling) | `mqadmin` | `updateTopic` | `sendMessage` / `consumeMessage` | 完整闭环 |
| [ActiveMQ Artemis](/products/artemis/docker-tooling) | `artemis` | queue create | producer/consumer/browser | 完整闭环 |
| [ActiveMQ Classic](/products/activemq-classic/docker-tooling) | `activemq` / `activemq-admin` | 管理入口 | 内置 CLI/示例闭环 | 完整收录 |
| [RabbitMQ](/products/rabbitmq/docker-tooling) | `rabbitmqctl` / `rabbitmqadmin` | declare queue | management HTTP API | API 辅助 |
| [NATS](/products/nats/docker-tooling) | `/nats-server` | 无 | 无镜像内建收发 CLI | 仅状态 |

点击产品名查看 `demos/<product>/docker/` 中的命令、输出和断言。RabbitMQ 的 Ubuntu 分层采集另见[容器内命令](/products/rabbitmq/docker-commands)和[命令示例与结果](/products/rabbitmq/docker-command-ops)。
