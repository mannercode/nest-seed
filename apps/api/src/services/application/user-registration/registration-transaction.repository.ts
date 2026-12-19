import { MongoConnection, MongoTransactionRepository } from '@mannercode/nest-common'
import { Injectable } from '@nestjs/common'

@Injectable()
export class RegistrationTransactionRepository extends MongoTransactionRepository {
    constructor(connection: MongoConnection) {
        super(connection)
    }
}
