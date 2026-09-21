| Global master            | Examples                                      | Why it is global                                |
| ------------------------ | --------------------------------------------- | ----------------------------------------------- |
| Organisation / Company   | Elecbits, XOR                                 | Used by every project                           |
| Plant / Site             | Bengaluru Plant, Pune Plant                   | A plant can handle many projects                |
| Warehouse                | Stores \- FT, WIP \- FT, Finished Goods \- FT | Shared inventory location                       |
| Warehouse Type           | Stores, IQC Hold, Rework, Scrap, Transit      | Defines warehouse behaviour                     |
| Zone                     | Receiving Zone, ESD Zone, FG Zone             | Reusable physical area                          |
| Aisle                    | A-01, A-02                                    | Physical navigation                             |
| Rack                     | Rack-A01                                      | Shared storage structure                        |
| Shelf                    | Shelf-A01-03                                  | Reusable location                               |
| Bin                      | Bin-A01-03-02                                 | Exact storage location                          |
| Tray / Tote              | TRAY-00045, ESD Tray 12                       | Reusable physical container                     |
| Location barcode         | QR or barcode for each location               | Enables scanning                                |
| UOM                      | Nos, Reel, Box, Pack, Kg, Meter               | Reused across all projects                      |
| UOM conversion           | 1 Retwoel \= 1,000 Nos                        | Converts transaction quantity to stock quantity |
| Material / Item          | MCU, PCB, resistor, connector                 | Same material may be used in many projects      |
| Item Group               | MCU, Resistor, PCB, Cable                     | Common classification                           |
| Brand                    | ST, TI, Samsung                               | Shared manufacturer/brand data                  |
| Manufacturer             | STMicroelectronics                            | Shared supplier identity                        |
| MPN                      | STM32F407VGT6                                 | Global technical identity                       |
| Barcode / SKU            | Internal barcode, supplier barcode            | Search and scan identity                        |
| Batch configuration      | Batch required, expiry required               | Material control rule                           |
| Serial configuration     | Serial required, Product UID                  | Traceability rule                               |
| Product UID rule         | `SC100-2026-0001`                             | Unique finished-product identity                |
| Packaging type           | Reel, ESD bag, carton, tray                   | Standard packing definition                     |
| Storage condition        | ESD, temperature, humidity                    | Reusable handling rule                          |
| Quality status           | Accepted, Hold, Rejected, Rework, Scrap       | Common inventory eligibility                    |
| Inspection plan          | MCU IQC Plan, PCB IQC Plan                    | Reused for similar materials                    |
| Defect code              | Bent pin, wrong MPN, damaged PCB              | Standard quality classification                 |
| NCR reason               | Supplier defect, transit damage               | Standard nonconformance reason                  |
| MRB disposition          | Rework, Return, Use-as-is, Scrap              | Standard decision options                       |
| Ownership type           | XOR-owned, Customer-owned, Vendor-owned       | Consistent ownership tracking                   |
| Supplier / Vendor        | Supplier master                               | Shared commercial identity                      |
| Customer                 | Customer master                               | Shared across projects                          |
| Customer-approved vendor | Vendor relationship                           | Reusable customer sourcing rule                 |
| Price List               | Supplier price, customer price                | Shared pricing structure                        |
| Item Price               | MCU price, PCB price                          | Reused commercial data                          |
| Reorder rule             | Minimum level, safety stock, MOQ              | Planning rule for material                      |
| Lead-time rule           | 15 days for MCU                               | Used in planning                                |
| Putaway rule             | PCB → ESD Rack, resistor → Component Rack     | Standard storage logic                          |
| Picking rule             | FIFO, location priority                       | Standard issue logic                            |
| Transfer reason          | Production issue, warehouse transfer          | Standard transaction reason                     |
| Adjustment reason        | Damage, count variance, opening stock         | Audit consistency                               |
| Scrap reason             | Bent pin, expired, failed test                | Standard reporting                              |
| Return reason            | Excess, wrong material, defect                | Reusable workflow                               |
| Cost centre              | Production, QA, R\&D                          | Accounting/reporting dimension                  |
| Inventory account        | Raw Material Stock, WIP Stock                 | Shared accounting setup                         |
| Valuation method         | FIFO, Moving Average, Standard                | Company/material valuation rule                 |
| Role / Permission        | Stores User, QA User, Inventory Admin         | Shared access control                           |
| Approval rule            | GRN approval, scrap approval                  | Common governance                               |
| Notification rule        | Shortage alert, overdue IQC                   | Shared escalation logic                         |
